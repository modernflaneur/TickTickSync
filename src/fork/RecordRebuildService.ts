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
import { LIST_PROPERTY, listChanged, planDefaults, planRecordRebuild, planSummary, readNote, unsyncedIn, VaultTaskIndex, type DefaultChange, type RebuildPlan } from './recordRebuild';
import { actionNotice } from './actionNotice';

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

	/**
	 * True while the original plugin is switched on: the two share one
	 * database, so nothing here writes to it then (its own listeners and
	 * deferred jobs included, not only the plugin's sync and events).
	 */
	private standingDown(): boolean {
		return !!this.plugin.originalIsOn?.();
	}

	/** Notes in TickTickSync's backup folder never count as holding a task. */
	isIgnored(path: string): boolean {
		const backup = folderOf(getSettings().bkupFolder);
		return !!backup && path.startsWith(backup + '/');
	}

	private isNote(file: TAbstractFile | null | undefined): file is TFile {
		return file instanceof TFile && file.extension === 'md';
	}

	/** true while scanVault() reads the notes */
	private scanning = false;
	/** notes changed or renamed while the scan ran: read again before it ends */
	private readonly changedInScan = new Set<string>();
	/** notes that could not be read in the last scan */
	unreadable: string[] = [];

	/** Read one note into the index. False when it exists but can't be read. */
	private async readInto(path: string): Promise<boolean> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!this.isNote(file) || this.isIgnored(path)) {
			this.index.remove(path);
			return true; // gone (or not a note any more): nothing to read
		}
		try {
			this.index.set(path, readNote(await this.app.vault.cachedRead(file)));
			return true;
		} catch (error) {
			log.warn(`Record rebuild: could not read ${path}`, error instanceof Error ? error.message : String(error));
			return false;
		}
	}

	/**
	 * Read every note once and index the task ids it holds. The index counts
	 * as complete only when every note was read: a note that can't be read
	 * (after a second try) leaves it incomplete, and then nothing relies on it.
	 * Notes changed while the scan runs are read again before it ends.
	 */
	async scanVault(): Promise<void> {
		this.index.clear();
		this.changedInScan.clear();
		this.scanning = true;
		const failed = new Set<string>();
		try {
			let read = 0;
			for (const file of this.app.vault.getMarkdownFiles()) {
				if (this.isIgnored(file.path)) continue;
				if (!(await this.readInto(file.path))) failed.add(file.path);
				// let the interface breathe on large vaults
				if (++read % 250 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
			}
			for (let pass = 0; pass < 5 && (this.changedInScan.size > 0 || failed.size > 0); pass++) {
				const again = new Set([...this.changedInScan, ...failed]);
				this.changedInScan.clear();
				failed.clear();
				for (const path of again) if (!(await this.readInto(path))) failed.add(path);
			}
		} finally {
			this.scanning = false;
		}
		// still changing after five passes: those notes are read again by their change events
		for (const path of this.changedInScan) failed.add(path);
		this.changedInScan.clear();
		this.unreadable = [...failed].sort();
		this.index.complete = failed.size === 0;
	}

	private eventsRegistered = false;

	/** Keep the index in step with the vault while the plugin runs. */
	registerEvents(): void {
		if (this.eventsRegistered) return;
		this.eventsRegistered = true;
		this.plugin.registerEvent(this.app.metadataCache.on('changed', (file, data) => {
			if (!this.isNote(file)) return;
			if (this.scanning) {
				this.changedInScan.add(file.path);
				return;
			}
			if (!this.index.complete) return;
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
			if (this.scanning) this.changedInScan.add(file.path);
			this.index.rename(oldPath, file.path);
			if (this.isIgnored(file.path)) this.index.remove(file.path);
			this.scheduleClear(oldPath);
		}));
	}

	/** Run the rebuild once per session, before the first synchronization. */
	async ensureRun(): Promise<void> {
		// the database is opened by initDB(); until then there is no record to rebuild
		if (this.ran || !db || this.standingDown()) return;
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
			if (this.standingDown()) {
				this.ran = false;
				return emptyPlan();
			}
			const started = performance.now();
			await this.scanVault();
			if (!this.index.complete) {
				// never guess: with a note unread, the record is left as it was
				// and the plugin behaves as the original until the next try
				this.ran = false;
				log.warn(`Record rebuild: ${this.unreadable.length} note(s) could not be read (${this.unreadable.join(', ')}). The record was left as it was; it is tried again at the next sync.`);
				if (!this.reported.has('unreadable')) {
					this.reported.add('unreadable');
					new Notice(`TickTickSync: ${this.unreadable.length} note(s) could not be read, so this device's task record was left as it was. It is tried again at the next sync. Details are in the developer console.`, 15000);
				}
				return emptyPlan();
			}
			const tasks = (await db.tasks.toArray()).map((lt) => ({ localId: lt.localId, taskId: lt.taskId, file: lt.file ?? '', deleted: !!lt.deleted, list: lt.task?.projectId }));
			const files = (await db.files.toArray()).map((f) => ({ path: f.path, defaultProjectId: f.defaultProjectId, defaultFromProperty: f.defaultFromProperty, heldNewTasks: f.heldNewTasks }));
			const knownLists = await this.knownLists();
			// the lists the sync counts as existing (VaultSyncCoordinator): a task
			// of any other list has its lines removed there without a question
			const liveLists = new Set(knownLists);
			const settingsDefault = getSettings().defaultProjectId;
			if (settingsDefault) liveLists.add(settingsDefault);
			for (const f of files) if (f.defaultProjectId) liveLists.add(f.defaultProjectId);
			const gone = await this.goneNotes([...tasks.map((t) => t.file), ...files.map((f) => f.path)]);
			const plan = planRecordRebuild({
				tasks,
				files,
				index: this.index,
				exists: (path) => !gone.has(path),
				knownLists,
				liveLists,
				fullVaultSync: !!getSettings().enableFullVaultSync,
			});
			await this.apply(plan);
			this.report(plan);
			await this.reportHeld();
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

	/**
	 * Set or clear default notes, each only if its entry hasn't changed since
	 * it was read. A note that becomes a list's note while it holds task lines
	 * not in TickTick yet is marked to hold them (heldNewTasks).
	 */
	private async applyDefaults(changes: DefaultChange[]): Promise<void> {
		for (const d of changes) {
			const row = await db.files.get(d.path);
			if ((row?.defaultProjectId ?? undefined) !== (d.was ?? undefined)) continue;
			const keepHold = !!d.list && row?.defaultProjectId === d.list && !!row?.heldNewTasks;
			// the note became the list's note here only through its property (this
			// device's record didn't have it as the list's note): whatever its name,
			// it isn't the plugin's own list note, so it is never renamed or moved
			// without the user's button
			const adopted = !!d.list && d.fromProperty && (row?.defaultProjectId !== d.list || !!row?.adoptedFromProperty);
			await db.files.put({ ...row, path: d.path, defaultProjectId: d.list, defaultFromProperty: d.fromProperty, heldNewTasks: (!!d.hold || keepHold) || undefined, adoptedFromProperty: adopted || undefined });
		}
	}

	/**
	 * True when the note's new task lines wait for the user: the synchronization
	 * then doesn't send them to TickTick.
	 */
	async holdsNewTasks(path: string | undefined): Promise<boolean> {
		if (!db || !path) return false;
		return (await db.files.get(path))?.heldNewTasks === true;
	}

	/**
	 * The user's go for a held note: its new task lines are sent at the next
	 * synchronization. Returns false when the note wasn't held.
	 */
	async sendHeldTasks(path: string): Promise<boolean> {
		if (!db) return false;
		const row = await db.files.get(path);
		if (!row?.heldNewTasks) return false;
		await db.files.put({ ...row, heldNewTasks: undefined });
		this.reported.delete(`held:${path}`);
		log.info(`${path}: its new tasks are sent to TickTick at the next sync, as asked.`);
		return true;
	}

	/**
	 * A Notice with a button for each held note that still has task lines not
	 * in TickTick, once per session. A held note with none left is let go.
	 */
	private async reportHeld(): Promise<void> {
		if (!this.index.complete) return;
		const full = !!getSettings().enableFullVaultSync;
		for (const row of await db.files.toArray()) {
			if (!row.heldNewTasks) continue;
			const waiting = unsyncedIn(this.index.facts(row.path), full);
			if (waiting === 0) {
				if (this.isNote(this.app.vault.getAbstractFileByPath(row.path))) await db.files.put({ ...row, heldNewTasks: undefined });
				continue;
			}
			const key = `held:${row.path}`;
			if (this.reported.has(key)) continue;
			this.reported.add(key);
			await this.askHeld(row.path, row.defaultProjectId, waiting);
		}
	}

	/** The Notice with the "Send them to TickTick" button for one held note. */
	private async askHeld(path: string, listId: string | undefined, waiting: number | undefined): Promise<void> {
		this.reminded.set(path, Date.now());
		const list = listId ? (await db.projects.get(listId))?.project?.name ?? listId : 'its list';
		const count = waiting ? `${waiting} task(s)` : 'tasks';
		log.info(`${path} became the note of list ${list} from its ${LIST_PROPERTY} property and holds ${count} not in TickTick yet. They wait for the user.`);
		actionNotice(
			`TickTickSync: "${path}" is now the note of list "${list}" (from its ${LIST_PROPERTY} property). It has ${count} that are not in TickTick yet. Nothing is sent until you choose.`,
			'Send them to TickTick',
			async () => {
				if (await this.sendHeldTasks(path)) new Notice(`They are sent at the next sync.`);
			},
		);
	}

	/** when each held note's Notice was last shown */
	private readonly reminded = new Map<string, number>();

	/**
	 * A new task line in a held note was not sent (for example one typed in
	 * the editor): show the note's button again, at most every five minutes,
	 * so the user can still let its tasks go.
	 */
	remindHeld(path: string): void {
		if (!db || this.standingDown()) return;
		if (Date.now() - (this.reminded.get(path) ?? 0) < 5 * 60 * 1000) return;
		this.reminded.set(path, Date.now());
		void (async () => {
			const row = await db.files.get(path);
			if (!row?.heldNewTasks) return;
			const waiting = this.index.complete ? unsyncedIn(this.index.facts(path), !!getSettings().enableFullVaultSync) : undefined;
			await this.askHeld(path, row.defaultProjectId, waiting);
		})().catch((error) => log.warn(`Could not show the held tasks of ${path}`, error));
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
		if (!db || this.standingDown()) return false;
		return await doWithLock(LOCK_TASKS, async () => {
			if (this.standingDown()) return false;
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
		if (!db || !this.index.complete || this.standingDown()) return;
		await doWithLock(LOCK_TASKS, async () => this.follow());
	}

	/** followListProperties without the lock; `alsoKnown` are list ids just fetched from TickTick. */
	private async follow(alsoKnown: Iterable<string> = []): Promise<void> {
		if (!db || !this.index.complete || this.standingDown()) return;
		const files = await db.files.toArray();
		const taskFiles = (await db.tasks.toArray()).map((t) => t.file ?? '');
		const knownLists = await this.knownLists();
		for (const id of alsoKnown) if (id) knownLists.add(id);
		const plan = planDefaults({
			files,
			index: this.index,
			exists: (path) => this.isNote(this.app.vault.getAbstractFileByPath(path)),
			knownLists,
			taskFiles,
			fullVaultSync: !!getSettings().enableFullVaultSync,
		});
		if (plan.defaults.length > 0) {
			await db.transaction('rw', db.files, async () => this.applyDefaults(plan.defaults));
			for (const d of plan.defaults) log.info(`${d.path} ${d.list ? `is now the default note of list ${d.list}` : 'is no longer a default note'}, from its ${LIST_PROPERTY} property`);
		}
		this.report(plan);
		await this.reportHeld();
	}

	/**
	 * The lists were just fetched from TickTick, before the plugin creates a
	 * note for each list that has none. A list this device didn't know yet (on
	 * a fresh device, all of them) may already be named by a note's property:
	 * that note becomes its note first, so no second note is made for it.
	 * Called inside the synchronization's lock, so it takes none itself.
	 */
	async adoptFetchedLists(listIds: string[]): Promise<void> {
		if (!db || !this.index.complete || this.standingDown()) return;
		const known = await this.knownLists();
		if (listIds.every((id) => !id || known.has(id))) return;
		await this.follow(listIds);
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
			// the user chose this note's list here: nothing is held for it
			await db.files.put({ ...row, path, defaultProjectId: listId || undefined, defaultFromProperty: !!listId, heldNewTasks: undefined, adoptedFromProperty: undefined });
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

	/**
	 * Write the property on the notes the user confirmed (the list shown in the
	 * dialog). Each is checked again just before it is written: a note whose
	 * entry changed while the dialog was open (it is no longer the list's only
	 * default note here, or its property now says something) is skipped, and
	 * nothing is written to a note that wasn't shown. Returns how many were
	 * written and what was skipped.
	 */
	async writeListPropertiesFromRecord(confirmed: { path: string; list: string }[]): Promise<{ written: number; skipped: string[] }> {
		const skipped: string[] = [];
		let written = 0;
		for (const w of confirmed) {
			const ok = await doWithLock(LOCK_TASKS, async () => {
				const now = await this.listPropertiesToWrite();
				if (!now.write.some((x) => x.path === w.path && x.list === w.list)) return false;
				await this.writeListProperty(w.path, w.list);
				return true;
			});
			if (ok) written++;
			else skipped.push(`${w.path} (list ${w.list}) changed since the dialog opened`);
		}
		for (const line of skipped) log.warn(`Write list properties: skipped ${line}`);
		return { written, skipped };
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

/** A plan that changes nothing. */
function emptyPlan(): RebuildPlan {
	return { repoint: [], keepFiles: [], dropFiles: [], defaults: [], clashes: [], left: [], counts: { tasks: 0, inStep: 0, lists: 0, listsInStep: 0 } };
}
