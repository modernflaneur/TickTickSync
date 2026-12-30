/**
 * Brainforest fork: fixes from the second review (29 November), the parts
 * without Obsidian or a database. Made-up ids, notes and settings only.
 */
import { describe, expect, it, vi } from 'vitest';
import { LIST_PROPERTY, planDefaults, planRecordRebuild, readNote, scanTaskLines, taskIdsInText, unsyncedIn, VaultTaskIndex } from '@/fork/recordRebuild';
import { FirstLoadCopy, settingsFromOriginal, StandDown } from '@/fork/identity';
import { isNamedAfterList, listNoteName } from '@/fork/listNotes';

const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const line = (id: string, title = 'Task') => `- [ ] ${title} #ticktick %%[ticktick_id:: ${id}]%%`;
const newLine = (title = 'New task') => `- [ ] ${title} #ticktick`;
const withList = (list: string, body = '') => `---\n${LIST_PROPERTY}: ${list}\n---\n${body}`;

function indexOf(notes: Record<string, string>): VaultTaskIndex {
	const index = new VaultTaskIndex();
	for (const [path, text] of Object.entries(notes)) index.set(path, readNote(text));
	index.complete = true;
	return index;
}

describe('reading task lines (review finding 4)', () => {
	it('ignores an example task in the properties at the top, also in a block scalar', () => {
		const text = ['---', 'example: |', `  ${line(A)}`, `  ${newLine()}`, '---', line(B)].join('\n');
		expect(taskIdsInText(text)).toEqual([B]);
		// the sync reads every raw line, so the hold counts this one (third review, finding 1)
		expect(scanTaskLines(text).unsynced).toBe(1);
	});

	it('ignores tasks in a quoted code fence', () => {
		const text = ['> ```md', `> ${line(A)}`, '> ```', `> ${line(B)}`].join('\n');
		expect(taskIdsInText(text)).toEqual([B]);
	});

	it('closes a fence only with the same character, at least as long', () => {
		const text = ['````', '```', line(A), '```', '````', '~~~', '```', line(A), '~~~', line(B)].join('\n');
		expect(taskIdsInText(text)).toEqual([B]);
	});

	it('counts task lines that are not in TickTick yet', () => {
		const text = [line(A), newLine(), newLine('Another'), '- [ ] untagged', '- [x] done untagged', '* [ ] star #ticktick'].join('\n');
		const facts = readNote(text);
		expect(facts).toMatchObject({ ids: [A], unsynced: 2, untagged: 2 });
		expect(unsyncedIn(facts)).toBe(2);
		expect(unsyncedIn(facts, true)).toBe(4);
	});
	it('counts the boxes 2.0.17 and later also send: [/] and [-]', () => {
		const facts = scanTaskLines(['- [-] Dropped #ticktick', '- [/] Started #ticktick', '- [-] plain', '- [/] plain', '- [?] other #ticktick'].join('\n'));
		expect(facts).toMatchObject({ unsynced: 2, untagged: 2 });
	});

});

describe('a note that becomes a list note while it holds new tasks (review finding 1)', () => {
	const known = new Set(['list-1']);
	const exists = () => true;

	it('is marked to hold them', () => {
		const index = indexOf({ 'Planting.md': withList('list-1', newLine()) });
		const plan = planDefaults({ files: [], index, exists, knownLists: known, taskFiles: [] });
		expect(plan.defaults).toEqual([{ path: 'Planting.md', list: 'list-1', fromProperty: true, was: undefined, hold: 1 }]);
	});

	it('also when it was the note of another list, and counts untagged lines with full-vault sync', () => {
		const index = indexOf({ 'Planting.md': withList('list-1', '- [ ] plain') });
		const files = [{ path: 'Planting.md', defaultProjectId: 'list-2' }];
		expect(planDefaults({ files, index, exists, knownLists: known, taskFiles: [] }).defaults[0].hold).toBeUndefined();
		expect(planDefaults({ files, index, exists, knownLists: known, taskFiles: [], fullVaultSync: true }).defaults[0].hold).toBe(1);
	});

	it('is not held when it was already the list note, or holds no new tasks', () => {
		const files = [{ path: 'Planting.md', defaultProjectId: 'list-1' }];
		const index = indexOf({ 'Planting.md': withList('list-1', newLine()), 'Other.md': withList('list-1', line(A)) });
		// only the marker changes for Planting.md
		const marker = planDefaults({ files, index: indexOf({ 'Planting.md': withList('list-1', newLine()) }), exists, knownLists: known, taskFiles: [] });
		expect(marker.defaults).toEqual([{ path: 'Planting.md', list: 'list-1', fromProperty: true, was: 'list-1' }]);
		// no new tasks: not held
		const clean = planDefaults({ files: [], index: indexOf({ 'Other.md': withList('list-1', line(A)) }), exists, knownLists: known, taskFiles: [] });
		expect(clean.defaults[0].hold).toBeUndefined();
		expect(index.paths()).toHaveLength(2);
	});
});

describe('a deleted task whose note was renamed while the plugin was off (review finding 2)', () => {
	it('keeps its record and the gone note entry, so its line is not removed without a question', () => {
		const index = indexOf({ 'New name.md': line(A) });
		const plan = planRecordRebuild({
			tasks: [{ localId: 'tt:' + A, taskId: A, file: 'Old name.md', deleted: true }],
			files: [{ path: 'Old name.md' }, { path: 'New name.md' }],
			index,
			exists: (p) => p === 'New name.md',
			knownLists: new Set(),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.keepFiles).toEqual(['Old name.md']);
		expect(plan.dropFiles).toEqual([]);
		expect(plan.left[0]).toContain('clean-up question');
	});

	it("drops a gone list note's entry (so the note isn't re-created) but still keeps the task's record", () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'tt:' + A, taskId: A, file: 'Old list.md', deleted: true }],
			files: [{ path: 'Old list.md', defaultProjectId: 'list-1' }],
			index: indexOf({ 'New list.md': line(A) }),
			exists: (p) => p === 'New list.md',
			knownLists: new Set(['list-1']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.keepFiles).toEqual([]);
		expect(plan.dropFiles).toEqual(['Old list.md']);
	});

	it('still clears a deleted task whose note is gone and whose line is in no note', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'tt:' + A, taskId: A, file: 'Gone.md', deleted: true }],
			files: [{ path: 'Gone.md' }],
			index: indexOf({}),
			exists: () => false,
			knownLists: new Set(),
		});
		expect(plan.repoint).toEqual([{ localId: 'tt:' + A, taskId: A, from: 'Gone.md', to: '' }]);
		expect(plan.dropFiles).toEqual(['Gone.md']);
	});
});

describe('list notes named by the plugin (review finding 2, renames)', () => {
	it("tells the plugin's own list notes from the user's", () => {
		expect(listNoteName('Garden: beds / pots')).toBe('Garden- beds - pots');
		expect(isNamedAfterList('Tasks/Garden.md', 'Garden')).toBe(true);
		expect(isNamedAfterList('Projects/Planting.md', 'Garden')).toBe(false);
		expect(isNamedAfterList('Planting.md', undefined)).toBe(false);
	});
});

describe('settings copied on first load (defaults and credentials)', () => {
	it('never copies the token, a legacy password or user name', () => {
		const copy = settingsFromOriginal(JSON.stringify({ version: '1.0.5', token: 'placeholder-token', password: 'placeholder-password', username: 'someone@example.invalid', baseURL: 'ticktick.com' }));
		expect(copy).toEqual({ version: '1.0.5', baseURL: 'ticktick.com' });
		expect(JSON.stringify(copy)).not.toMatch(/placeholder|example\.invalid/);
	});

	function fakeFile(initial: Record<string, unknown> | null) {
		let onDisk: Record<string, unknown> | null = initial;
		const save = vi.fn(async (d: Record<string, unknown>) => {
			onDisk = JSON.parse(JSON.stringify(d));
		});
		return {
			file: { load: async () => (onDisk ? JSON.parse(JSON.stringify(onDisk)) : null), save },
			save,
			set: (d: Record<string, unknown> | null) => { onDisk = d; },
			get: () => onDisk,
		};
	}

	it('saves the copy while the settings file is empty, and over its own copy', async () => {
		const f = fakeFile(null);
		const guard = new FirstLoadCopy(f.file);
		expect(await guard.save({ version: '2.0.15', a: 1 })).toBe(true);
		expect(await guard.save({ version: '2.0.16', a: 1 })).toBe(true);
		expect(f.get()).toEqual({ version: '2.0.16', a: 1 });
		expect(guard.lost).toBe(false);
	});

	it('never overwrites settings that arrived before the first write, even {}', async () => {
		const f = fakeFile({});
		const guard = new FirstLoadCopy(f.file);
		expect(await guard.save({ version: '2.0.15' })).toBe(false);
		expect(f.save).not.toHaveBeenCalled();
		expect(guard.lost).toBe(true);
	});

	it('never overwrites settings that arrived between two writes', async () => {
		const f = fakeFile(null);
		const guard = new FirstLoadCopy(f.file);
		await guard.save({ version: '2.0.15' });
		f.set({ version: '2.0.16', fromOtherDevice: true });
		expect(await guard.save({ version: '2.0.16' })).toBe(false);
		expect(f.get()).toEqual({ version: '2.0.16', fromOtherDevice: true });
		expect(guard.lost).toBe(true);
	});
});

describe('standing down when the original is switched on later (defaults and credentials)', () => {
	it('is checked each time, and warns once while the original stays on', () => {
		const enabled = new Set<string>();
		const warn = vi.fn();
		const standDown = new StandDown('tickticksync-brainforest', () => enabled, warn);
		expect(standDown.now()).toBe(false);
		enabled.add('tickticksync');
		expect(standDown.now()).toBe(true);
		expect(standDown.now()).toBe(true);
		expect(warn).toHaveBeenCalledTimes(1);
		enabled.delete('tickticksync');
		expect(standDown.now()).toBe(false);
	});
});
