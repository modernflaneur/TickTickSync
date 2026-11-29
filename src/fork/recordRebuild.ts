/**
 * Brainforest fork: the task-to-note record follows the vault.
 *
 * Since 2.0 the plugin keeps, in a database on each device, which note holds
 * each task (`tasks.file`). Obsidian Sync does not carry that database, so two
 * devices drift apart, and a device whose record is wrong writes a task into a
 * second note. The vault already holds the shared truth: each task line carries
 * its id as `%%[ticktick_id:: …]%%`.
 *
 * This file is pure (no Obsidian, no database): it reads ids out of note text,
 * keeps an index of which note holds which id, and plans the changes that bring
 * one device's record in line with the vault. The plan never edits a note; it
 * only changes the record. Where the vault is unclear (one id in two notes), it
 * keeps the existing record and reports a clash.
 */

/** What one note tells the record. */
export interface NoteFacts {
	/** ids of the tasks whose lines are in the note, each once */
	ids: string[];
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

/** What a note's text tells the record. */
export function readNote(text: string): NoteFacts {
	return { ids: taskIdsInText(text) };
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
}

export interface RebuildInput {
	tasks: RecordTask[];
	index: VaultTaskIndex;
	/** true when a note exists in the vault */
	exists: (path: string) => boolean;
}

/** A task the record will point at another note. */
export interface TaskRepoint {
	localId: string;
	taskId: string;
	from: string;
	to: string;
}

/** Something the vault doesn't make clear, so the record is left as it is. */
export interface Clash {
	kind: 'task';
	/** the task id */
	id: string;
	/** the notes that hold it */
	paths: string[];
	/** what the record keeps */
	kept: string;
}

export interface RebuildPlan {
	repoint: TaskRepoint[];
	clashes: Clash[];
	/** what was left alone, for the log */
	left: string[];
	counts: { tasks: number; inStep: number };
}

/**
 * The changes that bring this device's record in line with the vault.
 *
 * For each task in the record:
 *  - its id is in exactly one note: the record points at that note;
 *  - its id is in two or more notes: the record is kept, and a clash reported;
 *  - its id is in no note: the record is kept (the next sync decides, as before).
 */
export function planRecordRebuild(input: RebuildInput): RebuildPlan {
	const repoint: TaskRepoint[] = [];
	const clashes: Clash[] = [];
	const left: string[] = [];
	let inStep = 0;

	for (const t of input.tasks) {
		if (!t.taskId) continue;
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
		else left.push(`task ${t.taskId}: the record says ${t.file}, but no note holds it`);
	}

	return { repoint, clashes, left, counts: { tasks: input.tasks.length, inStep } };
}

/** The plan in one line, for the log. */
export function planSummary(plan: RebuildPlan): string {
	const parts = [`${plan.counts.inStep} of ${plan.counts.tasks} tasks already in step`];
	if (plan.repoint.length) parts.push(`${plan.repoint.length} pointed at the note that holds them`);
	if (plan.clashes.length) parts.push(`${plan.clashes.length} clashes left as they were`);
	if (plan.left.length) parts.push(`${plan.left.length} other entries left alone`);
	return parts.join('; ') + '.';
}
