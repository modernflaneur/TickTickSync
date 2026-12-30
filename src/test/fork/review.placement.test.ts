/**
 * Brainforest fork: with project folders on, a list's new tasks go to the note
 * whose property names the list, not to the computed folder path (review
 * finding 3). Made-up tasks and notes; nothing talks to TickTick.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { VaultSyncCoordinator } from '@/services/VaultSyncCoordinator';
import { db } from '@/db/dexie';
import type { ITask } from '@/api/types/Task';

vi.mock('obsidian', () => ({ App: vi.fn(), Modal: vi.fn(), Notice: vi.fn(), Plugin: vi.fn(), TFile: class TFile {}, TFolder: vi.fn(), MarkdownView: vi.fn() }));
vi.mock('@/db/dexie', () => ({
	db: {
		files: { toArray: vi.fn() },
		projects: { get: vi.fn(async () => ({ id: 'list-1', project: { id: 'list-1', name: 'Garden' } })) },
	},
}));
const recordedNote = vi.fn(async () => 'Projects/Planting.md' as string | undefined);
vi.mock('@/db/files', () => ({ getFile: vi.fn().mockResolvedValue(undefined), getFilepathForProjectId: () => recordedNote() }));
vi.mock('@/db/projects', () => ({ getPausedProjectIds: vi.fn().mockResolvedValue(new Set()) }));
vi.mock('@/settings', () => ({
	getSettings: vi.fn(() => ({ SyncTag: '', SyncProject: '', tagAndOr: 1, defaultProjectId: 'inbox', keepProjectFolders: true, inboxID: 'inbox' })),
}));
vi.mock('@/modals/TaskDeletionModal', () => ({ TaskDeletionModal: vi.fn() }));
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const task = { id: 'task-1', projectId: 'list-1' } as ITask;

describe('placement with project folders on (Brainforest fork)', () => {
	let coordinator: VaultSyncCoordinator;
	const folderSync = {
		getFilePathForTask: vi.fn(async () => 'Tasks/Outdoor/Garden.md'),
		getFolderPathForTask: vi.fn(async () => 'Tasks/Outdoor'),
		ensureFolderExists: vi.fn(async () => {}),
	};
	const existing = new Set(['Projects/Planting.md']);

	beforeEach(() => {
		vi.clearAllMocks();
		const app = { vault: { getAbstractFileByPath: vi.fn((p: string) => (existing.has(p) ? Object.assign(new TFile(), { path: p }) : null)) } };
		recordedNote.mockResolvedValue('Projects/Planting.md');
		const plugin = {};
		coordinator = new VaultSyncCoordinator(app as never, plugin as never, folderSync as never);
	});

	const target = () => (coordinator as unknown as { determineTargetFile(t: ITask, c: Map<string, string>): Promise<string | undefined> }).determineTargetFile(task, new Map());

	it('uses the note whose property names the list', async () => {
		vi.mocked(db.files.toArray).mockResolvedValue([{ path: 'Projects/Planting.md', defaultProjectId: 'list-1', defaultFromProperty: true }] as never);
		expect(await target()).toBe('Projects/Planting.md');
		expect(folderSync.getFilePathForTask).not.toHaveBeenCalled();
	});

	it('uses the list\'s recorded note when no note names the list (as the original does since 2.0.17)', async () => {
		vi.mocked(db.files.toArray).mockResolvedValue([{ path: 'Projects/Planting.md', defaultProjectId: 'list-1' }] as never);
		expect(await target()).toBe('Projects/Planting.md');
	});

	it('ignores a property note that is gone', async () => {
		recordedNote.mockResolvedValue('Gone.md');
		vi.mocked(db.files.toArray).mockResolvedValue([{ path: 'Gone.md', defaultProjectId: 'list-1', defaultFromProperty: true }] as never);
		expect(await target()).toBe('Tasks/Outdoor/Garden.md');
	});
});
