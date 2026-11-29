/**
 * Brainforest fork: fixes from the third review (Codex round 2, 29 November),
 * the parts that need no database. Made-up notes and ids only; nothing here
 * talks to TickTick.
 */
import { describe, expect, it, vi } from 'vitest';
import { LIST_PROPERTY, planDefaults, planRecordRebuild, planTasks, readNote, scanTaskLines, taskIdsInText, VaultTaskIndex } from '@/fork/recordRebuild';
import { FirstLoadCopy } from '@/fork/identity';
import { isUsersListNote } from '@/fork/listNotes';

const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const line = (id: string, title = 'Task') => `- [ ] ${title} #ticktick %%[ticktick_id:: ${id}]%%`;
const newLine = (title = 'Example') => `- [ ] ${title} #ticktick`;
const withList = (list: string, body = '') => `---\n${LIST_PROPERTY}: ${list}\n---\n${body}`;

function indexOf(notes: Record<string, string>): VaultTaskIndex {
	const index = new VaultTaskIndex();
	for (const [path, text] of Object.entries(notes)) index.set(path, readNote(text));
	index.complete = true;
	return index;
}

describe('finding 1: the hold counts every line the sync would send', () => {
	it('counts a new task line inside a fenced example, as the sync reads it', () => {
		const text = ['```md', newLine(), '```'].join('\n');
		expect(scanTaskLines(text)).toEqual({ ids: [], unsynced: 1, untagged: 0 });
	});

	it('so a note adopted with only a fenced example is held', () => {
		const index = indexOf({ 'Planting.md': withList('list-1', ['```', newLine(), '```'].join('\n')) });
		const plan = planDefaults({ files: [], index, exists: () => true, knownLists: new Set(['list-1']), taskFiles: [] });
		expect(plan.defaults).toEqual([{ path: 'Planting.md', list: 'list-1', fromProperty: true, was: undefined, hold: 1 }]);
	});

	it("uses the plugin's own id test: a line with the dataview id form is not new", () => {
		const text = ['- [ ] Done before #ticktick [ticktick_id:: abc] %%', '- [ ] Odd ticktick_id text #ticktick'].join('\n');
		// the second line has no id the plugin recognises, so the sync would send it
		expect(scanTaskLines(text).unsynced).toBe(1);
	});
});

describe('earlier finding: a fence closes only with nothing after it', () => {
	it('does not close a backtick block on a line of three backticks followed by js', () => {
		const text = ['```', '```js', line(A), '```', line(B)].join('\n');
		expect(taskIdsInText(text)).toEqual([B]);
	});

	it('closes with trailing spaces, and a backtick fence whose info has a backtick is not a fence', () => {
		expect(taskIdsInText(['```', line(A), '```   ', line(B)].join('\n'))).toEqual([B]);
		expect(taskIdsInText(['``` a`b', line(A)].join('\n'))).toEqual([A]);
	});
});

describe('finding 3: a task of an unknown list is never pointed at a note', () => {
	const index = indexOf({ 'Renamed.md': line(A) });
	const exists = (p: string) => p !== 'Old name.md';

	it('leaves the record of a task whose list the sync would count as gone', () => {
		const tasks = [{ localId: 'l1', taskId: A, file: 'Old name.md', list: 'list-gone' }];
		const plan = planTasks({ tasks, index, exists, liveLists: new Set(['list-1']) });
		expect(plan.repoint).toEqual([]);
		expect(plan.left.join('\n')).toContain('list-gone');
	});

	it('still points a task of a known list at the note that holds it', () => {
		const tasks = [{ localId: 'l1', taskId: A, file: 'Old name.md', list: 'list-1' }];
		const plan = planTasks({ tasks, index, exists, liveLists: new Set(['list-1']) });
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: 'Old name.md', to: 'Renamed.md' }]);
	});

	it('holds nothing back when the sync knows no list at all (it then removes nothing either)', () => {
		const tasks = [{ localId: 'l1', taskId: A, file: 'Old name.md', list: 'list-gone' }];
		expect(planTasks({ tasks, index, exists, liveLists: new Set() }).repoint).toHaveLength(1);
	});
});

describe('finding 3, diff check: live lists are those the sync sees after the plan', () => {
	it("doesn't count a list whose only entry is a gone note the plan drops", () => {
		// list L is not in the list cache; its only entry is L.md, which is gone;
		// the note was renamed to "L work.md", which has no property
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'L.md', list: 'list-L' }],
			files: [{ path: 'L.md', defaultProjectId: 'list-L' }],
			index: indexOf({ 'L work.md': line(A) }),
			exists: (p) => p !== 'L.md',
			knownLists: new Set(['list-1']),
			liveLists: new Set(['list-1']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.dropFiles).toEqual(['L.md']);
		expect(plan.left.join('\n')).toContain('list-L');
	});

	it("doesn't count a list whose entry the plan stops being a default note", () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Gone.md', list: 'list-L' }],
			files: [{ path: 'Home.md', defaultProjectId: 'list-L', defaultFromProperty: true }],
			index: indexOf({ 'Home.md': '', 'Moved.md': line(A) }),
			exists: (p) => p !== 'Gone.md',
			knownLists: new Set(['list-1']),
			liveLists: new Set(['list-1']),
		});
		expect(plan.defaults).toEqual([{ path: 'Home.md', list: undefined, fromProperty: false, was: 'list-L' }]);
		expect(plan.repoint).toEqual([]);
	});

	it('counts a list whose entry survives the plan', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'L.md', list: 'list-L' }],
			files: [{ path: 'L.md', defaultProjectId: 'list-L' }, { path: 'L home.md', defaultProjectId: 'list-L' }],
			index: indexOf({ 'L work.md': line(A), 'L home.md': '' }),
			exists: (p) => p !== 'L.md',
			knownLists: new Set(['list-1']),
			liveLists: new Set(['list-1']),
		});
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: 'L.md', to: 'L work.md' }]);
	});
});

describe('finding 2: a name match alone does not make a note the plugin\'s own', () => {
	it('treats an adopted note as the user\'s even when it is named after the list', () => {
		expect(isUsersListNote({ defaultFromProperty: true, adoptedFromProperty: true }, 'Projects/Garden.md', 'Garden')).toBe(true);
		expect(isUsersListNote({ defaultFromProperty: true }, 'Projects/Garden.md', 'Garden')).toBe(false);
		expect(isUsersListNote({ defaultFromProperty: true }, 'Projects/Planting.md', 'Garden')).toBe(true);
		expect(isUsersListNote({}, 'Projects/Planting.md', 'Garden')).toBe(false);
	});
});

describe('finding 4: the first-load copy is not written while Obsidian Sync is busy', () => {
	function fakeFile(initial: Record<string, unknown> | null) {
		let data = initial;
		const file = {
			load: vi.fn(async () => data),
			save: vi.fn(async (d: Record<string, unknown>) => {
				data = d;
			}),
		};
		return { file, set: (d: Record<string, unknown>) => (data = d), get: () => data };
	}

	it('waits until Sync is idle, then reads and writes', async () => {
		const f = fakeFile(null);
		let busy = 3;
		const wait = vi.fn(async () => {
			busy--;
		});
		const guard = new FirstLoadCopy(f.file, () => busy > 0, wait);
		expect(await guard.save({ version: '2.0.15' })).toBe(true);
		expect(wait).toHaveBeenCalledTimes(3);
		expect(f.get()).toEqual({ version: '2.0.15' });
	});

	it('keeps settings that Sync brought in while it waited', async () => {
		const f = fakeFile(null);
		let busy = true;
		const guard = new FirstLoadCopy(f.file, () => busy, async () => {
			f.set({ version: '2.0.16', fromOtherDevice: true });
			busy = false;
		});
		expect(await guard.save({ version: '2.0.15' })).toBe(false);
		expect(guard.lost).toBe(true);
		expect(f.file.save).not.toHaveBeenCalled();
		expect(f.get()).toEqual({ version: '2.0.16', fromOtherDevice: true });
	});

	it('reads again when Sync started during the read', async () => {
		const f = fakeFile(null);
		// idle, then busy right after the read, busy once more (Sync writes), then idle
		const states = [false, true, true, false, false];
		const busy = () => states.shift() ?? false;
		const guard = new FirstLoadCopy(f.file, busy, async () => {
			f.set({ version: '2.0.16' });
		});
		expect(await guard.save({ version: '2.0.15' })).toBe(false);
		expect(f.file.load).toHaveBeenCalledTimes(2);
		expect(f.file.save).not.toHaveBeenCalled();
	});

	it('stops waiting after its limit and then behaves as before', async () => {
		const f = fakeFile(null);
		const wait = vi.fn(async () => {});
		const guard = new FirstLoadCopy(f.file, () => true, wait, 4);
		expect(await guard.save({ version: '2.0.15' })).toBe(true);
		expect(wait).toHaveBeenCalledTimes(4);
	});
});
