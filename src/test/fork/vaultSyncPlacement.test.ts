import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { VaultSyncCoordinator } from '@/services/VaultSyncCoordinator';
import { db } from '@/db/dexie';
import type { LocalTask } from '@/db/schema';
import type { ITask } from '@/api/types/Task';

vi.mock('obsidian', () => ({
	App: vi.fn(),
	Modal: vi.fn(),
	Notice: vi.fn(),
	Plugin: vi.fn(),
	TFile: class TFile {},
	TFolder: vi.fn(),
	MarkdownView: vi.fn(),
}));
vi.mock('@/db/dexie', () => ({
	db: {
		tasks: { toArray: vi.fn(), update: vi.fn() },
		files: { toArray: vi.fn().mockResolvedValue([]) },
		projects: { toArray: vi.fn().mockResolvedValue([]) },
		transaction: vi.fn((_m: string, _t: unknown, cb: () => unknown) => cb()),
	},
}));
vi.mock('@/db/projects', () => ({ getPausedProjectIds: vi.fn().mockResolvedValue(new Set()) }));
vi.mock('@/db/files', () => ({ getFile: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/settings', () => ({
	getSettings: vi.fn(() => ({ SyncTag: '', SyncProject: '', tagAndOr: 1, defaultProjectId: 'inbox', keepProjectFolders: false, inboxID: 'inbox' })),
}));
vi.mock('@/modals/TaskDeletionModal', () => ({ TaskDeletionModal: vi.fn() }));
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

// Made-up tasks: a task pulled from TickTick that this device's record has in no note.
const task = { id: 'task-1', projectId: 'list-1' } as ITask;
const lt = (file: string): LocalTask => ({ localId: 'tt:task-1', taskId: 'task-1', task, updatedAt: 2000, file, source: 'ticktick' });

describe('VaultSyncCoordinator placement (Brainforest fork)', () => {
	let groups: Map<string, { toAdd: ITask[]; toUpdate: ITask[]; toDelete: ITask[] }>;
	let noteFor: ReturnType<typeof vi.fn>;
	let coordinator: VaultSyncCoordinator;
	const existing = new Set(['Projects/Garden.md', 'Tasks/List 1.md']);

	beforeEach(() => {
		vi.clearAllMocks();
		noteFor = vi.fn();
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => (existing.has(p) ? Object.assign(new TFile(), { path: p }) : null)),
			},
		};
		const plugin = {
			recordRebuild: { noteFor },
			fileMetadataService: { getFilepathForProjectId: vi.fn().mockResolvedValue('Tasks/List 1.md') },
		};
		coordinator = new VaultSyncCoordinator(app as never, plugin as never, undefined);
		vi.mocked(db.projects.toArray).mockResolvedValue([{ id: 'list-1', project: { id: 'list-1' } }] as never);
		const privates = coordinator as unknown as Record<string, unknown>;
		privates.confirmDeletions = vi.fn().mockResolvedValue(true);
		privates.ensureProjectFilesExist = vi.fn().mockResolvedValue(undefined);
		privates.removeOrphanedTaskLines = vi.fn().mockResolvedValue(undefined);
		privates.processFileGroups = vi.fn(async (g: typeof groups) => {
			groups = g;
		});
	});

	it("keeps a task in the one note that already holds it, instead of its list's note", async () => {
		vi.mocked(db.tasks.toArray).mockResolvedValue([lt('')] as never);
		noteFor.mockReturnValue({ kind: 'one', path: 'Projects/Garden.md' });

		await coordinator.syncVaultWithDatabase();

		expect([...groups.keys()]).toEqual(['Projects/Garden.md']);
		expect(groups.get('Projects/Garden.md')?.toAdd).toEqual([task]);
		expect(db.tasks.update).toHaveBeenCalledWith('tt:task-1', expect.objectContaining({ file: 'Projects/Garden.md' }));
	});

	it('does not write a task again when it is already in two notes', async () => {
		vi.mocked(db.tasks.toArray).mockResolvedValue([lt('')] as never);
		noteFor.mockReturnValue({ kind: 'clash', paths: ['A.md', 'B.md'] });

		await coordinator.syncVaultWithDatabase();

		expect(groups.size).toBe(0);
		expect(db.tasks.update).not.toHaveBeenCalled();
	});

	it("falls back to the list's note when no note holds the task", async () => {
		vi.mocked(db.tasks.toArray).mockResolvedValue([lt('')] as never);
		noteFor.mockReturnValue({ kind: 'none' });

		await coordinator.syncVaultWithDatabase();

		expect([...groups.keys()]).toEqual(['Tasks/List 1.md']);
	});

	it('uses the vault when the recorded note is gone', async () => {
		vi.mocked(db.tasks.toArray).mockResolvedValue([lt('Gone.md')] as never);
		noteFor.mockReturnValue({ kind: 'one', path: 'Projects/Garden.md' });

		await coordinator.syncVaultWithDatabase();

		expect(groups.get('Projects/Garden.md')?.toAdd).toEqual([task]);
	});

	it('never overrides a record that points at an existing note', async () => {
		vi.mocked(db.tasks.toArray).mockResolvedValue([lt('Tasks/List 1.md')] as never);
		noteFor.mockReturnValue({ kind: 'one', path: 'Projects/Garden.md' });

		await coordinator.syncVaultWithDatabase();

		expect(noteFor).not.toHaveBeenCalled();
		expect([...groups.keys()]).toEqual(['Tasks/List 1.md']);
	});
});
