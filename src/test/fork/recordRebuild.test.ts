import { describe, expect, it } from 'vitest';
import { LIST_PROPERTY, listOf, newListNoteText, planDefaults, planRecordRebuild, planSummary, propertiesOf, readNote, taskIdsInText, VaultTaskIndex } from '@/fork/recordRebuild';
import { pickDefaultFile } from '@/db/files';

// Made-up ids and notes only.
const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const C = 'ccccccccccccccccccccccc3';
const line = (id: string, title = 'Task', done = ' ') => `- [${done}] ${title} #ticktick %%[ticktick_id:: ${id}]%%`;

function indexOf(notes: Record<string, string>): VaultTaskIndex {
	const index = new VaultTaskIndex();
	for (const [path, text] of Object.entries(notes)) index.set(path, readNote(text));
	index.complete = true;
	return index;
}

describe('taskIdsInText', () => {
	it('finds the id of each task line, once', () => {
		const text = ['# Note', line(A), line(B, 'Done', 'x'), line(A, 'Again')].join('\n');
		expect(taskIdsInText(text)).toEqual([A, B]);
	});

	it('reads indented, quoted, starred, plus and numbered task lines', () => {
		const text = [`\t${line(A)}`, `> ${line(B)}`, `* [ ] Star %%[ticktick_id:: ${C}]%%`, `+ [ ] Plus %%[ticktick_id::x1]%%`, `1. [ ] Num %%[ticktick_id:: n1 ]%%`].join('\n');
		expect(taskIdsInText(text)).toEqual([A, B, C, 'x1', 'n1']);
	});

	it('ignores marks outside task lines and inside code blocks', () => {
		const text = [
			`Some text %%[ticktick_id:: ${A}]%%`,
			'```',
			line(B),
			'```',
			'~~~md',
			line(C),
			'~~~',
			`- plain list item %%[ticktick_id:: ${C}]%%`,
		].join('\n');
		expect(taskIdsInText(text)).toEqual([]);
	});

	it('ignores checklist item ids, which have no ticktick_id mark', () => {
		expect(taskIdsInText('\t- [ ] item %%0123456789abcdef01234567%%')).toEqual([]);
	});

	it('copes with Windows line ends and empty text', () => {
		expect(taskIdsInText(`${line(A)}\r\n${line(B)}\r\n`)).toEqual([A, B]);
		expect(taskIdsInText('')).toEqual([]);
	});
});

describe('VaultTaskIndex', () => {
	it('knows which notes hold an id, and follows changes, renames and deletes', () => {
		const index = indexOf({ 'One.md': line(A), 'Two.md': `${line(A)}\n${line(B)}` });
		expect(index.holders(A)).toEqual(['One.md', 'Two.md']);
		expect(index.holders(B)).toEqual(['Two.md']);

		index.set('One.md', readNote('no tasks now'));
		expect(index.holders(A)).toEqual(['Two.md']);

		index.rename('Two.md', 'Folder/Two.md');
		expect(index.holders(A)).toEqual(['Folder/Two.md']);
		expect(index.holders(B)).toEqual(['Folder/Two.md']);
		expect(index.facts('Two.md')).toBeUndefined();

		index.remove('Folder/Two.md');
		expect(index.holders(A)).toEqual([]);
		expect(index.holders(B)).toEqual([]);
		expect(index.holders(C)).toEqual([]);
	});

	it('ignores a rename of a note it never read', () => {
		const index = indexOf({ 'One.md': line(A) });
		index.rename('Unknown.md', 'Other.md');
		expect(index.paths()).toEqual(['One.md']);
	});
});

describe('planRecordRebuild: the task-to-note record', () => {
	const exists = (paths: string[]) => (p: string) => paths.includes(p);

	it('points a task at the one note that holds it', () => {
		const index = indexOf({ 'Project.md': line(A), 'Tasks/List.md': '' });
		const plan = planRecordRebuild({
			tasks: [{ localId: 'tt:' + A, taskId: A, file: 'Tasks/List.md' }],
			files: [],
			index,
			knownLists: new Set(),
			exists: exists(['Project.md', 'Tasks/List.md']),
		});
		expect(plan.repoint).toEqual([{ localId: 'tt:' + A, taskId: A, from: 'Tasks/List.md', to: 'Project.md' }]);
		expect(plan.clashes).toEqual([]);
	});

	it('fills in the note of a task the record had in no note', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: '' }],
			files: [],
			index: indexOf({ 'Project.md': line(A) }),
			knownLists: new Set(),
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: '', to: 'Project.md' }]);
	});

	it('changes nothing when the record already matches', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Project.md' }],
			files: [],
			index: indexOf({ 'Project.md': line(A) }),
			knownLists: new Set(),
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.counts).toEqual({ tasks: 1, inStep: 1, lists: 0, listsInStep: 0 });
	});

	it('does not guess when one id is in two notes: keeps the record and reports a clash', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Two.md' }],
			files: [],
			index: indexOf({ 'One.md': line(A), 'Two.md': line(A) }),
			knownLists: new Set(),
			exists: exists(['One.md', 'Two.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.clashes).toEqual([{ kind: 'task', id: A, paths: ['One.md', 'Two.md'], kept: 'Two.md' }]);
	});

	it('reports a clash even when the record points at neither copy', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Elsewhere.md' }],
			files: [],
			index: indexOf({ 'One.md': line(A), 'Two.md': line(A), 'Elsewhere.md': '' }),
			knownLists: new Set(),
			exists: exists(['One.md', 'Two.md', 'Elsewhere.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.clashes[0].kept).toBe('Elsewhere.md');
	});

	it('leaves a task alone when no note holds it but its note exists', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Project.md' }],
			files: [],
			index: indexOf({ 'Project.md': 'text only' }),
			knownLists: new Set(),
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.left).toHaveLength(1);
	});

	it("leaves a deleted task's record to the plugin's own deletion handling", () => {
		const plan = planRecordRebuild({
			tasks: [
				{ localId: 'a', taskId: A, file: '', deleted: true },
				{ localId: 'b', taskId: B, file: 'Other.md', deleted: true },
				{ localId: 'c', taskId: C, file: 'Gone.md', deleted: true },
			],
			files: [],
			index: indexOf({ 'P.md': `${line(A)}\n${line(B)}`, 'Other.md': '' }),
			knownLists: new Set(),
			exists: (p) => p !== 'Gone.md',
		});
		expect(plan.repoint).toEqual([{ localId: 'c', taskId: C, from: 'Gone.md', to: '' }]);
	});

	it('handles many tasks at once and sums up', () => {
		const index = indexOf({ 'P.md': `${line(A)}\n${line(B)}`, 'Q.md': line(B), 'R.md': line(C) });
		const plan = planRecordRebuild({
			tasks: [
				{ localId: 'a', taskId: A, file: 'P.md' },
				{ localId: 'b', taskId: B, file: 'P.md' },
				{ localId: 'c', taskId: C, file: 'P.md' },
			],
			files: [],
			index,
			knownLists: new Set(),
			exists: exists(['P.md', 'Q.md', 'R.md']),
		});
		expect(plan.repoint.map((r) => r.taskId)).toEqual([C]);
		expect(plan.clashes.map((c) => c.id)).toEqual([B]);
		expect(planSummary(plan)).toBe('1 of 3 tasks already in step; 1 pointed at the note that holds them; 1 clashes left as they were.');
	});

	it('clears the note of a task whose note is gone and that no note holds', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Deleted.md' }],
			files: [],
			index: indexOf({ 'Other.md': 'nothing' }),
			knownLists: new Set(),
			exists: exists(['Other.md']),
		});
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: 'Deleted.md', to: '' }]);
		expect(planSummary(plan)).toContain('1 whose note is gone now in no note');
	});

	it('points a task whose note is gone at the note that holds it now', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Old name.md' }],
			files: [{ path: 'Old name.md' }],
			index: indexOf({ 'New name.md': line(A) }),
			knownLists: new Set(),
			exists: exists(['New name.md']),
		});
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: 'Old name.md', to: 'New name.md' }]);
		expect(plan.dropFiles).toEqual(['Old name.md']);
	});

	it('keeps a clash as it is even when the recorded note is gone', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Gone.md' }],
			files: [],
			index: indexOf({ 'One.md': line(A), 'Two.md': line(A) }),
			knownLists: new Set(),
			exists: exists(['One.md', 'Two.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.clashes[0].kept).toBe('Gone.md');
	});
});

describe('planRecordRebuild: entries of notes that are gone', () => {
	it('removes each entry whose note no longer exists, with or without a list', () => {
		const plan = planRecordRebuild({
			tasks: [],
			files: [{ path: 'Here.md', defaultProjectId: 'list-1' }, { path: 'Gone list.md', defaultProjectId: 'list-2' }, { path: 'Gone plain.md' }],
			index: indexOf({ 'Here.md': '' }),
			exists: (p) => p === 'Here.md',
			knownLists: new Set(),
		});
		expect(plan.dropFiles).toEqual(['Gone list.md', 'Gone plain.md']);
		expect(planSummary(plan)).toContain('2 entries of notes that are gone removed');
	});

	it('keeps every entry whose note exists', () => {
		const plan = planRecordRebuild({
			tasks: [],
			files: [{ path: 'A.md' }, { path: 'B.md', defaultProjectId: 'x' }],
			index: indexOf({ 'A.md': '', 'B.md': '' }),
			exists: () => true,
			knownLists: new Set(),
		});
		expect(plan.dropFiles).toEqual([]);
	});
});

const note = (list: unknown, body = '') => `---\ntitle: Made-up\n${LIST_PROPERTY}: ${JSON.stringify(list)}\n---\n${body}`;

describe('reading the list property', () => {
	it('reads the list id from the note properties', () => {
		expect(readNote(note('list-1', line(A)))).toEqual({ ids: [A], unsynced: 0, untagged: 0, list: 'list-1' });
		expect(readNote(`---\n${LIST_PROPERTY}: list-2\n---\n`).list).toBe('list-2');
		expect(readNote(`---\n${LIST_PROPERTY}: [list-3]\n---\n`).list).toBe('list-3');
	});

	it('has no list without the property, or with an empty one', () => {
		expect(readNote('no properties').list).toBeUndefined();
		expect(readNote('---\ntitle: x\n---\n').list).toBeUndefined();
		expect(readNote(`---\n${LIST_PROPERTY}:\n---\n`)).toEqual({ ids: [], unsynced: 0, untagged: 0 });
		expect(readNote(`---\n${LIST_PROPERTY}: ""\n---\n`)).toEqual({ ids: [], unsynced: 0, untagged: 0 });
		// a rule line later in the note is not a property block
		expect(propertiesOf('text\n---\nmore')).toEqual({});
	});

	it('reports a property it cannot use', () => {
		expect(readNote(`---\n${LIST_PROPERTY}: [a, b]\n---\n`).listProblem).toContain('names 2 lists');
		expect(readNote(`---\n${LIST_PROPERTY}: {x: 1}\n---\n`).listProblem).toContain('not a list id');
		expect(readNote('---\n: : bad: [\n---\n').listProblem).toContain('could not be read');
		expect(listOf(null).listProblem).toBeTruthy();
	});

	it('writes a property block for new list notes that reads back the same', () => {
		const text = newListNoteText('5f0c0ffee0000000000000aa', '== Added by TickTickSync (Brainforest) -- 2.0.16 == ');
		expect(text.startsWith('---\n')).toBe(true);
		expect(readNote(text).list).toBe('5f0c0ffee0000000000000aa');
		expect(newListNoteText(undefined, 'body')).toBe('body');
	});
});

describe('planDefaults: the default note follows the property', () => {
	const known = new Set(['list-1', 'list-2']);
	const run = (notes: Record<string, string>, files: { path: string; defaultProjectId?: string; defaultFromProperty?: boolean }[], taskFiles: string[] = []) =>
		planDefaults({ files, index: indexOf(notes), exists: (p) => p in notes, knownLists: known, taskFiles });

	it('makes the note that names a list its default note', () => {
		const plan = run({ 'Projects/Garden.md': note('list-1') }, []);
		expect(plan.defaults).toEqual([{ path: 'Projects/Garden.md', list: 'list-1', fromProperty: true, was: undefined }]);
		expect(plan.lists).toBe(1);
	});

	it("follows the property over this device's record", () => {
		const plan = run({ 'P.md': note('list-2') }, [{ path: 'P.md', defaultProjectId: 'list-1' }]);
		expect(plan.defaults).toEqual([{ path: 'P.md', list: 'list-2', fromProperty: true, was: 'list-1' }]);
	});

	it('only marks the entry when the record already agrees', () => {
		const plan = run({ 'P.md': note('list-1') }, [{ path: 'P.md', defaultProjectId: 'list-1' }]);
		expect(plan.defaults).toEqual([{ path: 'P.md', list: 'list-1', fromProperty: true, was: 'list-1' }]);
		expect(plan.listsInStep).toBe(1);
		const again = run({ 'P.md': note('list-1') }, [{ path: 'P.md', defaultProjectId: 'list-1', defaultFromProperty: true }]);
		expect(again.defaults).toEqual([]);
	});

	it("stops the list's other, empty default note being a default note", () => {
		const plan = run({ 'P.md': note('list-1'), 'Tasks/List 1.md': '' }, [{ path: 'Tasks/List 1.md', defaultProjectId: 'list-1' }]);
		expect(plan.defaults).toContainEqual({ path: 'Tasks/List 1.md', list: undefined, fromProperty: false, was: 'list-1' });
	});

	it('keeps another default note that still holds tasks, and says so', () => {
		const plan = run({ 'P.md': note('list-1'), 'Tasks/List 1.md': '' }, [{ path: 'Tasks/List 1.md', defaultProjectId: 'list-1' }], ['Tasks/List 1.md']);
		expect(plan.defaults.map((d) => d.path)).toEqual(['P.md']);
		expect(plan.left[0]).toContain('still holds tasks');
	});

	it('does not guess when two notes name one list: nothing changes, a clash is reported', () => {
		const plan = run({ 'A.md': note('list-1'), 'B.md': note('list-1') }, [{ path: 'A.md', defaultProjectId: 'list-1' }]);
		expect(plan.defaults).toEqual([]);
		expect(plan.clashes).toEqual([{ kind: 'list', id: 'list-1', paths: ['A.md', 'B.md'], kept: 'A.md' }]);
	});

	it('leaves a note alone whose property names an unknown list or is unusable', () => {
		const plan = run({ 'A.md': note('not-a-list'), 'B.md': `---\n${LIST_PROPERTY}: [list-1, list-2]\n---\n` }, [{ path: 'B.md', defaultProjectId: 'list-1', defaultFromProperty: true }]);
		expect(plan.defaults).toEqual([]);
		expect(plan.left).toHaveLength(2);
	});

	it('stops a note being a default note once its property is removed', () => {
		const plan = run({ 'P.md': 'no property now' }, [{ path: 'P.md', defaultProjectId: 'list-1', defaultFromProperty: true }]);
		expect(plan.defaults).toEqual([{ path: 'P.md', list: undefined, fromProperty: false, was: 'list-1' }]);
	});

	it('keeps defaults set without a property (by hand on this device, or by list name)', () => {
		const plan = run({ 'P.md': 'no property' }, [{ path: 'P.md', defaultProjectId: 'list-1' }]);
		expect(plan.defaults).toEqual([]);
	});

	it('works with the task plan: a default note emptied by the rebuild can stop being a default note', () => {
		const index = indexOf({ 'P.md': note('list-1', line(A)), 'Tasks/List 1.md': '' });
		const plan = planRecordRebuild({
			tasks: [{ localId: 'a', taskId: A, file: 'Tasks/List 1.md' }],
			files: [{ path: 'Tasks/List 1.md', defaultProjectId: 'list-1' }],
			index,
			exists: () => true,
			knownLists: known,
		});
		expect(plan.repoint.map((r) => r.to)).toEqual(['P.md']);
		expect(plan.defaults).toContainEqual({ path: 'Tasks/List 1.md', list: undefined, fromProperty: false, was: 'list-1' });
		expect(planSummary(plan)).toContain('1 default notes set from their property');
	});
});

describe('pickDefaultFile', () => {
	it('prefers the note whose property names the list, else the first as before', () => {
		const files = [{ path: 'A.md', defaultProjectId: 'l' }, { path: 'B.md', defaultProjectId: 'l', defaultFromProperty: true }];
		expect(pickDefaultFile(files, 'l')?.path).toBe('B.md');
		expect(pickDefaultFile([files[0]], 'l')?.path).toBe('A.md');
		expect(pickDefaultFile(files, 'other')).toBeUndefined();
	});
});
