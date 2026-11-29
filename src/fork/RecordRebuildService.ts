/**
 * Brainforest fork: carries out the record rebuild (see recordRebuild.ts) on
 * this device's database, keeps the vault index up to date, and reports.
 *
 * It changes only the record. It never edits a note and never talks to TickTick.
 */
import { Notice, TFile, type App, type TAbstractFile } from 'obsidian';
import type TickTickSync from '@/main';
import { db } from '@/db/dexie';
import { getSettings } from '@/settings';
import { doWithLock } from '@/utils/locks';
import log from '@/utils/logger';
import { planRecordRebuild, planSummary, readNote, VaultTaskIndex, type RebuildPlan } from './recordRebuild';

/** The same lock the synchronization uses, so the two never overlap. */
const LOCK_TASKS = 'LOCK_TASKS';

/** Where a task without a usable record should go, from the vault index. */
export type NoteForTask =
	| { kind: 'none' }
	| { kind: 'one'; path: string }
	| { kind: 'clash'; paths: string[] };

/** Normalise a folder setting: no leading or trailing slash, '' for the vault root. */
function folderOf(setting: string | undefined): string {
	return String(setting ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export class RecordRebuildService {
	readonly index = new VaultTaskIndex();
	private ran = false;
	/** clashes already reported this session, so a Notice is shown once */
	private readonly reported = new Set<string>();

	constructor(private readonly app: App, private readonly plugin: TickTickSync) {}

	/** Notes in TickTickSync's backup folder never count as holding a task. */
	isIgnored(path: string): boolean {
		const backup = folderOf(getSettings().bkupFolder);
		return !!backup && path.startsWith(backup + '/');
	}

	private isNote(file: TAbstractFile | null | undefined): file is TFile {
		return file instanceof TFile && file.extension === 'md';
	}

	/** Read every note once and index the task ids it holds. */
	async scanVault(): Promise<void> {
		this.index.clear();
		let read = 0;
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (this.isIgnored(file.path)) continue;
			try {
				this.index.set(file.path, readNote(await this.app.vault.cachedRead(file)));
			} catch (error) {
				log.warn(`Record rebuild: could not read ${file.path}`, error);
			}
			// let the interface breathe on large vaults
			if (++read % 250 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
		}
		this.index.complete = true;
	}

	private eventsRegistered = false;

	/** Keep the index in step with the vault while the plugin runs. */
	registerEvents(): void {
		if (this.eventsRegistered) return;
		this.eventsRegistered = true;
		this.plugin.registerEvent(this.app.metadataCache.on('changed', (file, data) => {
			if (!this.index.complete || !this.isNote(file)) return;
			if (this.isIgnored(file.path)) this.index.remove(file.path);
			else this.index.set(file.path, readNote(data));
		}));
		this.plugin.registerEvent(this.app.vault.on('delete', (file) => {
			this.index.remove(file.path);
			this.scheduleClear(file.path);
		}));
		this.plugin.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			this.index.rename(oldPath, file.path);
			if (this.isIgnored(file.path)) this.index.remove(file.path);
			this.scheduleClear(oldPath);
		}));
	}

	/** Run the rebuild once per session, before the first synchronization. */
	async ensureRun(): Promise<void> {
		// the database is opened by initDB(); until then there is no record to rebuild
		if (this.ran || !db) return;
		this.ran = true;
		try {
			await this.run();
		} catch (error) {
			log.error('Record rebuild failed; the record was left as it was.', error);
		}
	}

	/**
	 * Bring this device's record in line with the vault. Returns the plan that
	 * was carried out.
	 */
	async run(): Promise<RebuildPlan> {
		return await doWithLock(LOCK_TASKS, async () => {
			const started = performance.now();
			await this.scanVault();
			const tasks = (await db.tasks.toArray()).map((lt) => ({ localId: lt.localId, taskId: lt.taskId, file: lt.file ?? '' }));
			const files = (await db.files.toArray()).map((f) => ({ path: f.path, defaultProjectId: f.defaultProjectId }));
			const gone = await this.goneNotes([...tasks.map((t) => t.file), ...files.map((f) => f.path)]);
			const plan = planRecordRebuild({
				tasks,
				files,
				index: this.index,
				exists: (path) => !gone.has(path),
			});
			await this.apply(plan);
			this.report(plan);
			log.info(`Record rebuild: ${planSummary(plan)} (${Math.round(performance.now() - started)} ms)`);
			return plan;
		});
	}

	/**
	 * The paths, among those given, of notes that no longer exist. A path the
	 * vault doesn't know is checked on disk too (the vault's list can lag, and
	 * on a case-insensitive disk a path may differ only in case), so an entry is
	 * never treated as gone while its file is still there.
	 */
	private async goneNotes(paths: string[]): Promise<Set<string>> {
		const gone = new Set<string>();
		for (const path of new Set(paths)) {
			if (!path || this.app.vault.getAbstractFileByPath(path)) continue;
			try {
				if (await this.app.vault.adapter.exists(path)) continue;
			} catch {
				continue; // can't tell: treat as still there
			}
			gone.add(path);
		}
		return gone;
	}

	/** Write the plan to the database. Only the record changes. */
	private async apply(plan: RebuildPlan): Promise<void> {
		if (plan.repoint.length === 0 && plan.dropFiles.length === 0) return;
		await db.transaction('rw', db.tasks, db.files, async () => {
			for (const r of plan.repoint) {
				const current = await db.tasks.get(r.localId);
				// changed since it was read: leave it
				if (!current || (current.file ?? '') !== r.from) continue;
				await db.tasks.update(r.localId, { file: r.to });
			}
			for (const path of plan.dropFiles) await db.files.delete(path);
		});
		for (const r of plan.repoint) log.debug(`Record rebuild: task ${r.taskId} now in ${r.to || 'no note (its note is gone)'} (was ${r.from || 'no note'})`);
		for (const path of plan.dropFiles) log.debug(`Record rebuild: removed the entry of ${path}, which no longer exists`);
	}

	/**
	 * After a note is deleted or renamed while the plugin runs: remove its old
	 * entry when nothing else needs it (no list's default, no task recorded in
	 * it). Entries with tasks or a list are the synchronization's to handle, as
	 * before; the next start-up clears what is left.
	 */
	async clearGoneEntry(path: string): Promise<boolean> {
		if (!db) return false;
		return await doWithLock(LOCK_TASKS, async () => {
			if ((await this.goneNotes([path])).size === 0) return false;
			const entry = await db.files.get(path);
			if (!entry || entry.defaultProjectId) return false;
			if ((await db.tasks.where('file').equals(path).count()) > 0) return false;
			await db.files.delete(path);
			log.debug(`Removed the entry of ${path}, which no longer exists`);
			return true;
		});
	}

	private scheduleClear(path: string): void {
		if (!path.endsWith('.md')) return;
		// let the plugin's own delete and rename handling run first
		window.setTimeout(() => {
			this.clearGoneEntry(path).catch((error) => log.warn(`Could not clear the entry of ${path}`, error));
		}, 2000);
	}

	/** A Notice and a log line for each clash not reported yet this session. */
	private report(plan: RebuildPlan): void {
		for (const line of plan.left) log.debug(`Record rebuild left alone: ${line}`);
		const fresh = plan.clashes.filter((c) => !this.reported.has(`${c.kind}:${c.id}`));
		for (const c of fresh) {
			this.reported.add(`${c.kind}:${c.id}`);
			log.warn(`Record rebuild: task ${c.id} is in ${c.paths.length} notes (${c.paths.join(', ')}). Nothing was moved; the record keeps ${c.kept || 'no note'}.`);
		}
		if (fresh.length > 0) {
			new Notice(`TickTickSync: ${fresh.length} task(s) are in more than one note. Nothing was moved or deleted; please keep one copy of each. Details are in the developer console.`, 15000);
		}
	}

	/**
	 * Where a task without a usable record belongs, from the vault: the one note
	 * that holds it, a clash, or nothing known. Used by the synchronization so a
	 * task that is already in a note is not written into a second one.
	 */
	noteFor(taskId: string): NoteForTask {
		if (!this.index.complete || !taskId) return { kind: 'none' };
		const holders = this.index.holders(taskId).filter((p) => this.isNote(this.app.vault.getAbstractFileByPath(p)));
		if (holders.length === 1) return { kind: 'one', path: holders[0] };
		if (holders.length > 1) {
			const key = `task:${taskId}`;
			if (!this.reported.has(key)) {
				this.reported.add(key);
				log.warn(`Task ${taskId} is in ${holders.length} notes (${holders.join(', ')}). It was not written again; please keep one copy.`);
				new Notice(`TickTickSync: a task is in ${holders.length} notes, so it was not written again. Details are in the developer console.`, 15000);
			}
			return { kind: 'clash', paths: holders };
		}
		return { kind: 'none' };
	}
}
