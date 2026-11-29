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
import { LIST_PROPERTY, listChanged, planDefaults, planRecordRebuild, planSummary, readNote, VaultTaskIndex, type DefaultChange, type RebuildPlan } from './recordRebuild';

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
			const before = this.index.facts(file.path);
			if (this.isIgnored(file.path)) this.index.remove(file.path);
			else this.index.set(file.path, readNote(data));
			if (listChanged(before, this.index.facts(file.path))) this.scheduleFollow();
		}));
		this.plugin.registerEvent(this.app.vault.on('delete', (file) => {
			if (this.index.facts(file.path)?.list) this.scheduleFollow();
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
			const tasks = (await db.tasks.toArray()).map((lt) => ({ localId: lt.localId, taskId: lt.taskId, file: lt.file ?? '', deleted: !!lt.deleted }));
			const files = (await db.files.toArray()).map((f) => ({ path: f.path, defaultProjectId: f.defaultProjectId, defaultFromProperty: f.defaultFromProperty }));
			const gone = await this.goneNotes([...tasks.map((t) => t.file), ...files.map((f) => f.path)]);
			const plan = planRecordRebuild({
				tasks,
				files,
				index: this.index,
				exists: (path) => !gone.has(path),
				knownLists: await this.knownLists(),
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

	/** The list ids this device knows: its list cache and the inbox. */
	private async knownLists(): Promise<Set<string>> {
		const ids = new Set((await db.projects.toArray()).map((p) => p.id));
		const inbox = getSettings().inboxID;
		if (inbox) ids.add(inbox);
		return ids;
	}

	/** Set or clear default notes, each only if its entry hasn't changed since it was read. */
	private async applyDefaults(changes: DefaultChange[]): Promise<void> {
		for (const d of changes) {
			const row = await db.files.get(d.path);
			if ((row?.defaultProjectId ?? undefined) !== (d.was ?? undefined)) continue;
			await db.files.put({ ...row, path: d.path, defaultProjectId: d.list, defaultFromProperty: d.fromProperty });
		}
	}

	/** Write the plan to the database. Only the record changes. */
	private async apply(plan: RebuildPlan): Promise<void> {
		if (plan.repoint.length === 0 && plan.dropFiles.length === 0 && plan.defaults.length === 0) return;
		await db.transaction('rw', db.tasks, db.files, async () => {
			for (const r of plan.repoint) {
				const current = await db.tasks.get(r.localId);
				// changed since it was read: leave it
				if (!current || (current.file ?? '') !== r.from) continue;
				await db.tasks.update(r.localId, { file: r.to });
			}
			for (const path of plan.dropFiles) await db.files.delete(path);
			await this.applyDefaults(plan.defaults);
		});
		for (const d of plan.defaults) log.debug(`Record rebuild: ${d.path} ${d.list ? `is the default note of list ${d.list}` : 'is no longer a default note'} (was ${d.was ?? 'none'})`);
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
	private report(plan: Pick<RebuildPlan, 'clashes' | 'left'>): void {
		for (const line of plan.left) log.debug(`Record rebuild left alone: ${line}`);
		const fresh = plan.clashes.filter((c) => !this.reported.has(`${c.kind}:${c.id}`));
		for (const c of fresh) {
			this.reported.add(`${c.kind}:${c.id}`);
			if (c.kind === 'task') {
				log.warn(`Record rebuild: task ${c.id} is in ${c.paths.length} notes (${c.paths.join(', ')}). Nothing was moved; the record keeps ${c.kept || 'no note'}.`);
			} else {
				log.warn(`Record rebuild: list ${c.id} is named by the ${LIST_PROPERTY} property of ${c.paths.length} notes (${c.paths.join(', ')}). Its default note was left as it was: ${c.kept || 'none'}.`);
			}
		}
		const tasks = fresh.filter((c) => c.kind === 'task').length;
		const lists = fresh.length - tasks;
		if (tasks > 0) {
			new Notice(`TickTickSync: ${tasks} task(s) are in more than one note. Nothing was moved or deleted; please keep one copy of each. Details are in the developer console.`, 15000);
		}
		if (lists > 0) {
			new Notice(`TickTickSync: ${lists} list(s) are named by more than one note's ${LIST_PROPERTY} property. Their default notes were left as they were; please keep the property on one note. Details are in the developer console.`, 15000);
		}
	}

	/**
	 * While the plugin runs: a note's list property changed (set here, or
	 * carried in by vault sync). The default notes follow; tasks are not moved.
	 */
	async followListProperties(): Promise<void> {
		if (!db || !this.index.complete) return;
		await doWithLock(LOCK_TASKS, async () => {
			const files = await db.files.toArray();
			const taskFiles = (await db.tasks.toArray()).map((t) => t.file ?? '');
			const plan = planDefaults({
				files,
				index: this.index,
				exists: (path) => this.isNote(this.app.vault.getAbstractFileByPath(path)),
				knownLists: await this.knownLists(),
				taskFiles,
			});
			if (plan.defaults.length > 0) {
				await db.transaction('rw', db.files, async () => this.applyDefaults(plan.defaults));
				for (const d of plan.defaults) log.info(`${d.path} ${d.list ? `is now the default note of list ${d.list}` : 'is no longer a default note'}, from its ${LIST_PROPERTY} property`);
			}
			this.report(plan);
		});
	}

	private followSoon?: number;
	private scheduleFollow(): void {
		if (this.followSoon) window.clearTimeout(this.followSoon);
		this.followSoon = window.setTimeout(() => {
			this.followSoon = undefined;
			this.followListProperties().catch((error) => log.warn('Could not follow the notes\' list property', error));
		}, 1000);
	}

	/**
	 * Write a note's list property: the list id, or none. Used when the user
	 * sets (or clears) a note's default list. This edits the note's properties
	 * only, and records that the default came from the property.
	 */
	async writeListProperty(path: string, listId: string | undefined): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!this.isNote(file)) return;
		await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			if (listId) fm[LIST_PROPERTY] = listId;
			else delete fm[LIST_PROPERTY];
		});
		if (db) {
			const row = await db.files.get(path);
			await db.files.put({ ...row, path, defaultProjectId: listId || undefined, defaultFromProperty: !!listId });
		}
	}

	/**
	 * What "write list properties" would do on this device: each list with
	 * exactly one default note that doesn't carry the property yet. Lists with
	 * two or more default notes here are skipped (no guessing which one).
	 */
	async listPropertiesToWrite(): Promise<{ write: { path: string; list: string }[]; skipped: string[] }> {
		const write: { path: string; list: string }[] = [];
		const skipped: string[] = [];
		const byList = new Map<string, string[]>();
		for (const f of await db.files.toArray()) {
			if (!f.defaultProjectId || !this.isNote(this.app.vault.getAbstractFileByPath(f.path))) continue;
			byList.set(f.defaultProjectId, [...(byList.get(f.defaultProjectId) ?? []), f.path]);
		}
		for (const [list, paths] of [...byList].sort((a, b) => a[0].localeCompare(b[0]))) {
			if (paths.length > 1) {
				skipped.push(`list ${list} has ${paths.length} default notes on this device (${paths.sort().join(', ')}); set the property by hand on the one you want`);
				continue;
			}
			const facts = this.index.facts(paths[0]);
			if (facts?.list === list) continue;
			if (facts?.list || facts?.listProblem) {
				skipped.push(`${paths[0]} already has a ${LIST_PROPERTY} property that names another list or can't be read`);
				continue;
			}
			write.push({ path: paths[0], list });
		}
		return { write, skipped };
	}

	/** Write the property on each note listPropertiesToWrite() names. Returns how many were written. */
	async writeListPropertiesFromRecord(): Promise<number> {
		const { write, skipped } = await this.listPropertiesToWrite();
		for (const line of skipped) log.warn(`Write list properties: skipped ${line}`);
		let n = 0;
		for (const w of write) {
			await this.writeListProperty(w.path, w.list);
			n++;
		}
		return n;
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
