/**
 * Brainforest fork: fixes from the second review (29 November) in the list
 * handling: a list renamed in TickTick never renames the user's note by
 * itself, and lists just fetched adopt their property notes before a second
 * note is made. Made-up lists and notes; nothing talks to TickTick.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProject } from '@/api/types/Project';

const notices: { text: string; buttons: { label: string; click: () => void }[] }[] = [];
vi.mock('obsidian', () => {
	class TFile {
		path = '';
	}
	class Notice {
		readonly entry: { text: string; buttons: { label: string; click: () => void }[] };
		readonly messageEl: { createEl: (tag: string, o: { text: string }) => unknown };
		constructor(text: string) {
			this.entry = { text, buttons: [] };
			notices.push(this.entry);
			this.messageEl = {
				createEl: (_tag: string, o: { text: string; cls?: string }) => ({
					style: {},
					addEventListener: (_n: string, fn: (evt: { stopPropagation(): void }) => void) => {
						this.entry.buttons.push({ label: o.text, click: () => fn({ stopPropagation() {} }) });
					},
				}),
			};
		}
		hide() {}
	}
	return { App: vi.fn(), Modal: vi.fn(), Notice, Plugin: vi.fn(), TFile, TFolder: class TFolder {}, MarkdownView: vi.fn() };
});
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const projectsTable = new Map<string, { id: string; project: IProject }>();
const filesTable = new Map<string, { path: string; defaultProjectId?: string; defaultFromProperty?: boolean; adoptedFromProperty?: boolean }>();

vi.mock('@/db/dexie', () => ({
	db: {
		projects: { get: vi.fn(async (id: string) => projectsTable.get(id)), toArray: vi.fn(async () => [...projectsTable.values()]) },
		projectGroups: { get: vi.fn(async () => undefined) },
	},
}));
vi.mock('@/db/projects', () => ({
	getAllProjects: vi.fn(async () => [...projectsTable.values()].map(r => r.project)),
	getLocalProjectById: vi.fn(async (id: string) => projectsTable.get(id)),
	isProjectArchived: () => false,
	upsertProjectsPreservingState: vi.fn(async (projects: IProject[]) => {
		projects.forEach(p => projectsTable.set(p.id, { id: p.id, project: p }));
	}),
}));
const upsertFile = vi.fn(async (path: string, defaultProjectId?: string) => {
	filesTable.set(path, { ...filesTable.get(path), path, defaultProjectId });
});
const updateFilePath = vi.fn(async (_from: string, _to: string) => {});
vi.mock('@/db/files', () => ({
	upsertFile: (path: string, id?: string) => upsertFile(path, id),
	getAllFiles: vi.fn(async () => [...filesTable.values()]),
	getFile: vi.fn(async (p: string) => filesTable.get(p)),
	deleteFile: vi.fn(),
	getFilepathForProjectId: vi.fn(async (id: string) => [...filesTable.values()].find(f => f.defaultProjectId === id)?.path),
	updateFilePathAndTasks: (from: string, to: string) => updateFilePath(from, to),
}));
vi.mock('@/settings', () => ({
	getSettings: vi.fn(() => ({ inboxID: 'inbox-1', inboxName: 'Inbox', keepProjectFolders: false })),
	getDefaultFolder: vi.fn(() => ''),
	updateSettings: vi.fn(),
}));
vi.mock('@/modals/FoundDuplicateListsModal', () => ({ FoundDuplicateListsModal: vi.fn() }));

import { TFile } from 'obsidian';
import { ProjectSyncService } from '@/services/ProjectSyncService';

function makeService(existing: string[]) {
	updateFilePath.mockClear();
	const vaultRename = vi.fn(async () => {});
	const renameFile = vi.fn(async () => {});
	const fileAt = (p: string) => (existing.includes(p) ? Object.assign(new TFile(), { path: p }) : null);
	const app = { vault: { getAbstractFileByPath: vi.fn(fileAt), rename: vaultRename, create: vi.fn() }, fileManager: { renameFile } };
	const adoptFetchedLists = vi.fn(async () => {});
	const plugin = {
		recordRebuild: { adoptFetchedLists },
		fileTaskQueries: { getAllFileMetadata: vi.fn(async () => ({})) },
	};
	const svc = new ProjectSyncService(app as never, plugin as never);
	return { svc, updateFilePath, vaultRename, renameFile, adoptFetchedLists };
}

describe('a list renamed in TickTick (review finding 2)', () => {
	beforeEach(() => {
		projectsTable.clear();
		filesTable.clear();
		notices.length = 0;
		upsertFile.mockClear();
	});

	it("doesn't rename the user's note that is the list's note by its property; it asks with a button", async () => {
		const { svc, updateFilePath, vaultRename, renameFile } = makeService(['Projects/Planting.md']);
		projectsTable.set('list-1', { id: 'list-1', project: { id: 'list-1', name: 'Garden' } as IProject });
		filesTable.set('Projects/Planting.md', { path: 'Projects/Planting.md', defaultProjectId: 'list-1', defaultFromProperty: true });

		await svc.checkProjectRename('list-1', 'Garden beds');

		expect(vaultRename).not.toHaveBeenCalled();
		expect(renameFile).not.toHaveBeenCalled();
		expect(updateFilePath).not.toHaveBeenCalled();
		expect(notices).toHaveLength(1);
		expect(notices[0].text).toContain('Projects/Planting.md');

		// asked once per session
		await svc.checkProjectRename('list-1', 'Garden beds');
		expect(notices).toHaveLength(1);

		notices[0].buttons[0].click();
		await new Promise((r) => setTimeout(r, 0));
		expect(renameFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'Projects/Planting.md' }), 'Garden beds.md');
		expect(updateFilePath).toHaveBeenCalledWith('Projects/Planting.md', 'Garden beds.md');
	});

	it("still renames the plugin's own list note, as the original does", async () => {
		const { svc, updateFilePath, vaultRename } = makeService(['Garden.md']);
		projectsTable.set('list-1', { id: 'list-1', project: { id: 'list-1', name: 'Garden' } as IProject });
		filesTable.set('Garden.md', { path: 'Garden.md', defaultProjectId: 'list-1', defaultFromProperty: true });

		await svc.checkProjectRename('list-1', 'Garden beds');

		expect(vaultRename).toHaveBeenCalled();
		expect(updateFilePath).toHaveBeenCalledWith('Garden.md', 'Garden beds.md');
		expect(notices).toHaveLength(0);
	});
});

describe('a list renamed in TickTick (third review, finding 2)', () => {
	beforeEach(() => {
		projectsTable.clear();
		filesTable.clear();
		notices.length = 0;
	});

	it("asks before renaming a note adopted by its property, even when it is named after the list", async () => {
		const { svc, updateFilePath, vaultRename, renameFile } = makeService(['Projects/Garden.md']);
		projectsTable.set('list-1', { id: 'list-1', project: { id: 'list-1', name: 'Garden' } as IProject });
		filesTable.set('Projects/Garden.md', { path: 'Projects/Garden.md', defaultProjectId: 'list-1', defaultFromProperty: true, adoptedFromProperty: true });

		await svc.checkProjectRename('list-1', 'Outdoors');

		expect(vaultRename).not.toHaveBeenCalled();
		expect(renameFile).not.toHaveBeenCalled();
		expect(updateFilePath).not.toHaveBeenCalled();
		expect(notices).toHaveLength(1);
		expect(notices[0].text).toContain('Projects/Garden.md');
	});
});

describe('lists just fetched from TickTick (review finding 3)', () => {
	beforeEach(() => {
		projectsTable.clear();
		filesTable.clear();
	});

	it('adopt their property notes before any list note is created', async () => {
		const { svc, adoptFetchedLists } = makeService([]);
		const order: string[] = [];
		adoptFetchedLists.mockImplementation(async () => {
			order.push('adopt');
			filesTable.set('Projects/Planting.md', { path: 'Projects/Planting.md', defaultProjectId: 'list-1', defaultFromProperty: true });
		});
		upsertFile.mockImplementation(async (path: string, id?: string) => {
			order.push(`upsert ${path}`);
			filesTable.set(path, { path, defaultProjectId: id });
		});

		await svc.saveProjectsToCache([{ id: 'list-1', name: 'Garden' } as IProject]);

		expect(adoptFetchedLists).toHaveBeenCalledWith(['list-1', 'inbox-1']);
		expect(order[0]).toBe('adopt');
		// no second note for the list
		expect(order).not.toContain('upsert Garden.md');
	});
});
