import { describe, expect, it } from 'vitest';
import { planRecordRebuild, planSummary, readNote, taskIdsInText, VaultTaskIndex } from '@/fork/recordRebuild';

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
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([{ localId: 'l1', taskId: A, from: '', to: 'Project.md' }]);
	});

	it('changes nothing when the record already matches', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Project.md' }],
			files: [],
			index: indexOf({ 'Project.md': line(A) }),
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.counts).toEqual({ tasks: 1, inStep: 1 });
	});

	it('does not guess when one id is in two notes: keeps the record and reports a clash', () => {
		const plan = planRecordRebuild({
			tasks: [{ localId: 'l1', taskId: A, file: 'Two.md' }],
			files: [],
			index: indexOf({ 'One.md': line(A), 'Two.md': line(A) }),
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
			exists: exists(['Project.md']),
		});
		expect(plan.repoint).toEqual([]);
		expect(plan.left).toHaveLength(1);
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
		});
		expect(plan.dropFiles).toEqual([]);
	});
});
