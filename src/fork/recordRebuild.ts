/**
 * Brainforest fork: the task-to-note record follows the vault.
 *
 * Since 2.0 the plugin keeps, in a database on each device, which note holds
 * each task (`tasks.file`). Obsidian Sync does not carry that database, so two
 * devices drift apart, and a device whose record is wrong writes a task into a
 * second note. The vault already holds the shared truth: each task line carries
 * its id as `%%[ticktick_id:: …]%%`.
 *
 * The same holds for a list's default note (`files.defaultProjectId`): it is
 * kept in the note's own `tickticksync-project` property, which vault sync
 * carries, and this device's database follows the property.
 *
 * This file is pure (no Obsidian, no database): it reads ids and the property
 * out of note text, keeps an index of which note holds which id, and plans the
 * changes that bring one device's record in line with the vault. The plan never
 * edits a note; it only changes the record. Where the vault is unclear (one id
 * in two notes, one list named by two notes), it keeps the existing record and
 * reports a clash.
 */
import YAML from 'yaml';

/** The note property that names the list a note is the default note of (its TickTick list id). */
export const LIST_PROPERTY = 'tickticksync-project';

/** What one note tells the record. */
export interface NoteFacts {
	/** ids of the tasks whose lines are in the note, each once */
	ids: string[];
	/** the list id its `tickticksync-project` property names */
	list?: string;
	/** why the property couldn't be used, when it is there but unusable */
	listProblem?: string;
}

/** A markdown task line: optional indentation or quote, a list marker, a checkbox. */
const TASK_LINE = /^[\s>]*(?:[-*+]|\d+\.) +\[.\]/u;
/** The id mark the plugin writes after a task: %%[ticktick_id:: <id>]%% */
const ID_MARK = /\[ticktick_id::\s*([^\]\s]+)\s*\]/u;
/** A fenced code block starts or ends. */
const FENCE = /^\s*(```|~~~)/u;

/**
 * The task ids in a note's text. Only task lines count (as the plugin itself
 * reads them); marks inside fenced code blocks are ignored.
 */
export function taskIdsInText(text: string): string[] {
	const ids = new Set<string>();
	let inFence = false;
	for (const line of String(text ?? '').split(/\r?\n/u)) {
		if (FENCE.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence || !TASK_LINE.test(line)) continue;
		const m = ID_MARK.exec(line);
		if (m?.[1]) ids.add(m[1]);
	}
	return [...ids];
}

/**
 * The note's properties (YAML front matter), {} when it has none, or null when
 * they are there but can't be read.
 */
export function propertiesOf(text: string): Record<string, unknown> | null {
	const t = String(text ?? '').replace(/^\uFEFF/u, '');
	if (!/^---\r?\n/u.test(t)) return {};
	const end = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u.exec(t.slice(3));
	if (!end) return {};
	try {
		const parsed: unknown = YAML.parse(t.slice(3, 3 + end.index));
		if (parsed === null || parsed === undefined) return {};
		if (typeof parsed !== 'object' || Array.isArray(parsed)) return null;
		return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
}

/** The list a note's property names, or why it can't be used. */
export function listOf(properties: Record<string, unknown> | null): { list?: string; listProblem?: string } {
	if (properties === null) return { listProblem: 'its properties could not be read' };
	const raw = properties[LIST_PROPERTY];
	const values = (Array.isArray(raw) ? raw : [raw])
		.filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
		.map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : null));
	if (values.length === 0) return {};
	if (values.some((v) => v === null)) return { listProblem: `its ${LIST_PROPERTY} property is not a list id` };
	const distinct = [...new Set(values as string[])];
	if (distinct.length > 1) return { listProblem: `its ${LIST_PROPERTY} property names ${distinct.length} lists; a note can be the default note of one only` };
	return { list: distinct[0] };
}

/** What a note's text tells the record. */
export function readNote(text: string): NoteFacts {
	return { ids: taskIdsInText(text), ...listOf(propertiesOf(text)) };
}

/** True when two readings of a note differ in what they say about its list. */
export function listChanged(a: NoteFacts | undefined, b: NoteFacts | undefined): boolean {
	return (a?.list ?? '') !== (b?.list ?? '') || (a?.listProblem ?? '') !== (b?.listProblem ?? '');
}

/** Which note holds which task id, kept up to date as notes change. */
export class VaultTaskIndex {
	private readonly notes = new Map<string, NoteFacts>();
	private readonly byId = new Map<string, Set<string>>();
	/** true once every note has been read */
	complete = false;

	clear(): void {
		this.notes.clear();
		this.byId.clear();
		this.complete = false;
	}

	/** Record what a note holds now (replaces what it held before). */
	set(path: string, facts: NoteFacts): void {
		this.remove(path);
		this.notes.set(path, facts);
		for (const id of facts.ids) {
			let paths = this.byId.get(id);
			if (!paths) {
				paths = new Set();
				this.byId.set(id, paths);
			}
			paths.add(path);
		}
	}

	/** A note is gone. */
	remove(path: string): void {
		const old = this.notes.get(path);
		if (!old) return;
		this.notes.delete(path);
		for (const id of old.ids) {
			const paths = this.byId.get(id);
			if (!paths) continue;
			paths.delete(path);
			if (paths.size === 0) this.byId.delete(id);
		}
	}

	/** A note was renamed or moved. */
	rename(oldPath: string, newPath: string): void {
		const old = this.notes.get(oldPath);
		if (!old) return;
		this.set(newPath, old);
		this.remove(oldPath);
	}

	/** The notes whose text holds the id, sorted. */
	holders(id: string): string[] {
		return [...(this.byId.get(id) ?? [])].sort();
	}

	facts(path: string): NoteFacts | undefined {
		return this.notes.get(path);
	}

	paths(): string[] {
		return [...this.notes.keys()].sort();
	}
}

/** One task as the record holds it. */
export interface RecordTask {
	localId: string;
	taskId: string;
	file: string;
	/** deleted in TickTick; the plugin removes its line itself */
	deleted?: boolean;
}

/** One note entry as the record holds it. */
export interface RecordFile {
	path: string;
	defaultProjectId?: string;
	defaultFromProperty?: boolean;
}

export interface RebuildInput {
	tasks: RecordTask[];
	files: RecordFile[];
	index: VaultTaskIndex;
	/** true when a note exists in the vault */
	exists: (path: string) => boolean;
	/** the TickTick list ids this device knows (its list cache and the inbox) */
	knownLists: Set<string>;
}

/** A task the record will point at another note. */
export interface TaskRepoint {
	localId: string;
	taskId: string;
	from: string;
	to: string;
}

/** A note entry whose default list changes: `list` undefined means "no longer a default note". */
export interface DefaultChange {
	path: string;
	list?: string;
	/** true when the list comes from the note's own property */
	fromProperty: boolean;
	/** what the entry said before, if anything */
	was?: string;
}

/** Something the vault doesn't make clear, so the record is left as it is. */
export interface Clash {
	/** a task id in two or more notes, or a list named by two or more notes' property */
	kind: 'task' | 'list';
	/** the task id or list id */
	id: string;
	/** the notes involved */
	paths: string[];
	/** what the record keeps */
	kept: string;
}

export interface RebuildPlan {
	/** tasks pointed at another note; `to` is '' when the task is in no note and its note is gone */
	repoint: TaskRepoint[];
	/** note entries to remove, because the note no longer exists */
	dropFiles: string[];
	/** default notes set or cleared to follow the notes' property */
	defaults: DefaultChange[];
	clashes: Clash[];
	/** what was left alone, for the log */
	left: string[];
	counts: { tasks: number; inStep: number; lists: number; listsInStep: number };
}

/**
 * Where each task goes in the record.
 *  - its id is in exactly one note: the record points at that note;
 *  - its id is in two or more notes: the record is kept, and a clash reported;
 *  - its id is in no note and its note is gone: the record says "in no note";
 *  - its id is in no note but its note exists: the record is kept.
 * A task deleted in TickTick keeps its record (the plugin's own deletion
 * handling uses it to remove the line), unless its note is gone.
 */
export function planTasks(input: Pick<RebuildInput, 'tasks' | 'index' | 'exists'>) {
	const repoint: TaskRepoint[] = [];
	const clashes: Clash[] = [];
	const left: string[] = [];
	let inStep = 0;

	for (const t of input.tasks) {
		if (!t.taskId) continue;
		if (t.deleted) {
			if (t.file && !input.exists(t.file)) repoint.push({ localId: t.localId, taskId: t.taskId, from: t.file, to: '' });
			else inStep++;
			continue;
		}
		const holders = input.index.holders(t.taskId);
		if (holders.length === 1) {
			const only = holders[0];
			if (t.file === only) inStep++;
			else repoint.push({ localId: t.localId, taskId: t.taskId, from: t.file ?? '', to: only });
			continue;
		}
		if (holders.length > 1) {
			clashes.push({ kind: 'task', id: t.taskId, paths: holders, kept: t.file ?? '' });
			continue;
		}
		// in no note
		if (!t.file) inStep++;
		else if (!input.exists(t.file)) repoint.push({ localId: t.localId, taskId: t.taskId, from: t.file, to: '' });
		else left.push(`task ${t.taskId}: the record says ${t.file}, but no note holds it`);
	}
	return { repoint, clashes, left, inStep };
}

/**
 * Each list's default note, from the notes' `tickticksync-project` property.
 *  - one note names a list: that note is its default note on this device; the
 *    list's other default notes on this device stop being default notes when
 *    no task is recorded in them (otherwise they stay, and the named note is
 *    preferred);
 *  - two or more notes name one list: nothing changes for that list, and a
 *    clash is reported;
 *  - a note whose property was removed stops being a default note, when its
 *    list came from the property;
 *  - a note whose property is unusable, or names a list this device doesn't
 *    know, is left as it is.
 * Notes without the property keep what this device's record says.
 */
export function planDefaults(input: Pick<RebuildInput, 'files' | 'index' | 'exists' | 'knownLists'> & {
	/** the note each task is recorded in, after the task plan */
	taskFiles: string[];
	/** entries that are being removed */
	dropFiles?: Set<string>;
}) {
	const defaults: DefaultChange[] = [];
	const clashes: Clash[] = [];
	const left: string[] = [];
	const dropped = input.dropFiles ?? new Set<string>();
	const rows = input.files.filter((f) => !dropped.has(f.path));
	const rowOf = new Map(rows.map((f) => [f.path, f]));
	const tasksIn = new Map<string, number>();
	for (const file of input.taskFiles) if (file) tasksIn.set(file, (tasksIn.get(file) ?? 0) + 1);

	// which notes name which list
	const claims = new Map<string, string[]>();
	for (const path of input.index.paths()) {
		const facts = input.index.facts(path);
		if (!facts || !input.exists(path)) continue;
		if (facts.listProblem) {
			left.push(`${path}: ${facts.listProblem}`);
			continue;
		}
		if (!facts.list) continue;
		if (!input.knownLists.has(facts.list)) {
			left.push(`${path}: its ${LIST_PROPERTY} property names a list this device doesn't know (${facts.list})`);
			continue;
		}
		claims.set(facts.list, [...(claims.get(facts.list) ?? []), path]);
	}

	let listsInStep = 0;
	for (const [list, paths] of [...claims].sort((a, b) => a[0].localeCompare(b[0]))) {
		if (paths.length > 1) {
			const kept = rows.filter((f) => f.defaultProjectId === list).map((f) => f.path).sort().join(', ');
			clashes.push({ kind: 'list', id: list, paths: paths.sort(), kept });
			continue;
		}
		const home = paths[0];
		const row = rowOf.get(home);
		let fine = true;
		if (!row || row.defaultProjectId !== list || !row.defaultFromProperty) {
			defaults.push({ path: home, list, fromProperty: true, was: row?.defaultProjectId });
			// already this list's default: only the marker changes, which isn't a real change
			if (row?.defaultProjectId !== list) fine = false;
		}
		for (const other of rows) {
			if (other.path === home || other.defaultProjectId !== list) continue;
			if ((tasksIn.get(other.path) ?? 0) > 0) {
				left.push(`${other.path}: also a default note of list ${list} on this device and still holds tasks; ${home} is preferred`);
				continue;
			}
			defaults.push({ path: other.path, list: undefined, fromProperty: false, was: list });
			fine = false;
		}
		if (fine) listsInStep++;
	}

	// a note's property was removed: it is no longer a default note
	for (const row of rows) {
		if (!row.defaultFromProperty || !row.defaultProjectId || !input.exists(row.path)) continue;
		const facts = input.index.facts(row.path);
		if (!facts || facts.list || facts.listProblem) continue;
		defaults.push({ path: row.path, list: undefined, fromProperty: false, was: row.defaultProjectId });
	}

	return { defaults, clashes, left, lists: claims.size, listsInStep };
}

/**
 * The changes that bring this device's record in line with the vault: where
 * each task is (planTasks), which note is each list's default note
 * (planDefaults), and each note entry whose note no longer exists is removed.
 */
export function planRecordRebuild(input: RebuildInput): RebuildPlan {
	const tasks = planTasks(input);
	const dropFiles = input.files.filter((f) => f.path && !input.exists(f.path)).map((f) => f.path).sort();
	const moved = new Map(tasks.repoint.map((r) => [r.localId, r.to]));
	const lists = planDefaults({
		...input,
		taskFiles: input.tasks.map((t) => (moved.has(t.localId) ? (moved.get(t.localId) as string) : t.file)),
		dropFiles: new Set(dropFiles),
	});
	return {
		repoint: tasks.repoint,
		dropFiles,
		defaults: lists.defaults,
		clashes: [...tasks.clashes, ...lists.clashes],
		left: [...tasks.left, ...lists.left],
		counts: { tasks: input.tasks.length, inStep: tasks.inStep, lists: lists.lists, listsInStep: lists.listsInStep },
	};
}

/** The plan in one line, for the log. */
export function planSummary(plan: RebuildPlan): string {
	const parts = [`${plan.counts.inStep} of ${plan.counts.tasks} tasks already in step`];
	const found = plan.repoint.filter((r) => r.to).length;
	const cleared = plan.repoint.length - found;
	if (found) parts.push(`${found} pointed at the note that holds them`);
	if (cleared) parts.push(`${cleared} whose note is gone now in no note`);
	if (plan.counts.lists) parts.push(`${plan.counts.listsInStep} of ${plan.counts.lists} lists named by a note already in step`);
	const set = plan.defaults.filter((d) => d.list && d.was !== d.list).length;
	const unset = plan.defaults.filter((d) => !d.list).length;
	if (set) parts.push(`${set} default notes set from their property`);
	if (unset) parts.push(`${unset} notes no longer default notes`);
	if (plan.dropFiles.length) parts.push(`${plan.dropFiles.length} entries of notes that are gone removed`);
	if (plan.clashes.length) parts.push(`${plan.clashes.length} clashes left as they were`);
	if (plan.left.length) parts.push(`${plan.left.length} other entries left alone`);
	return parts.join('; ') + '.';
}

/** The `tickticksync-project` property block for a new list note. */
export function newListNoteText(listId: string | undefined, body: string): string {
	if (!listId) return body;
	return `---\n${LIST_PROPERTY}: ${JSON.stringify(listId)}\n---\n${body}`;
}
