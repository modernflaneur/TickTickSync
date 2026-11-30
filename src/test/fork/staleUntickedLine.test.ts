// Brainforest fork: an old unticked line must not reopen a task that TickTick
// has done when the line is met by a whole-note scan (30 Nov 2026 incident:
// ten done tasks reopened at the fork's first sign-in).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type TickTickSync from '@/main';
import { TaskModificationDetector } from '@/services/TaskModificationDetector';

const dbUpdate = vi.fn();
vi.mock('@/db/projects', () => ({ getPausedProjectIds: vi.fn(async () => new Set()) }));
vi.mock('@/db/dexie', () => ({ db: { tasks: { update: (...a: unknown[]) => dbUpdate(...a) } } }));
vi.mock('@/db/files', () => ({ getFile: vi.fn(async () => undefined) }));

const NOTE = 'Lists/Next Actions.md';
const LINE = '- [ ] Arrange vaccine #ticktick %%[ticktick_id:: task-1]%% 📅 2026-11-09';

function makeDetector(savedStatus: number, recordFile = NOTE) {
	const api = { OpenTask: vi.fn(), CloseTask: vi.fn(), updateTask: vi.fn(), moveTaskProject: vi.fn() };
	const repo = {
		loadLocalTaskById: vi.fn().mockResolvedValue({
			localId: 'tt:task-1', taskId: 'task-1', file: recordFile,
			task: { id: 'task-1', title: 'Arrange vaccine', projectId: 'p1', status: savedStatus, lineHash: 'old-hash', dateHolder: {} },
		}),
		upsertTask: vi.fn(), reopenTask: vi.fn(), closeTask: vi.fn(),
	};
	const plugin = {
		taskParser: {
			hasTickTickId: () => true, hasTickTickTag: () => true, getTickTickId: () => 'task-1',
			isMarkdownTask: () => true, getLineHash: async () => 'new-hash', preserveTickTickTag: vi.fn(),
			convertLineToTask: vi.fn(async () => ({ id: 'task-1', title: 'Arrange vaccine', projectId: 'p1', status: 0 })),
			isTitleChanged: () => false, isTagsChanged: () => false, isParentIdChanged: () => false,
			isStatusChanged: (a: { status: number }, b: { status: number }) => a.status !== b.status,
			areItemsChanged: () => false, areRemindersChanged: () => false,
		},
		dateMan: { areDatesChanged: () => false },
		taskRepository: repo,
		tickTickRestAPI: api,
		fileMetadataService: { getFilepathForTask: vi.fn(async () => recordFile) },
	};
	const detector = new TaskModificationDetector({} as never, plugin as unknown as TickTickSync);
	return { detector, api, repo };
}

function check(detector: TaskModificationDetector, fromScan: boolean) {
	const fileMap = { getTaskRecord: () => ({ task: 'Arrange vaccine', taskLines: [LINE] }) };
	return (detector as unknown as {
		checkLineForModifications(fp: string, l: string, n: number, fm: unknown, pd?: unknown, fromScan?: boolean): Promise<boolean>;
	}).checkLineForModifications(NOTE, LINE, 0, fileMap, undefined, fromScan);
}

describe('stale unticked line vs a task TickTick has done', () => {
	beforeEach(() => vi.clearAllMocks());

	it('a scan never reopens it and sends nothing; the line is marked for rewrite', async () => {
		const { detector, api, repo } = makeDetector(2);
		expect(await check(detector, true)).toBe(false);
		expect(api.OpenTask).not.toHaveBeenCalled();
		expect(api.updateTask).not.toHaveBeenCalled();
		expect(repo.reopenTask).not.toHaveBeenCalled();
		expect(dbUpdate).toHaveBeenCalledWith('tt:task-1', { lastVaultSync: 0 });
	});

	it('a scan leaves the record alone when the task is recorded in another note', async () => {
		const { detector, api } = makeDetector(2, 'Other.md');
		expect(await check(detector, true)).toBe(false);
		expect(api.OpenTask).not.toHaveBeenCalled();
		expect(dbUpdate).not.toHaveBeenCalled();
	});

	it('unticking the line in the editor still reopens it (upstream behaviour)', async () => {
		const { detector, api, repo } = makeDetector(2);
		await check(detector, false);
		expect(api.OpenTask).toHaveBeenCalledWith('task-1', 'p1');
		expect(repo.reopenTask).toHaveBeenCalledWith('task-1');
	});

	it('an open task with an open line is not touched by the guard', async () => {
		const { detector, api } = makeDetector(0);
		await check(detector, true);
		expect(api.OpenTask).not.toHaveBeenCalled();
		expect(dbUpdate).not.toHaveBeenCalled();
	});
});
