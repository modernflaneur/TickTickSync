/**
 * Brainforest fork: fixes from the third review (Codex round 2, 29 November),
 * on the plugin's real database (fake-indexeddb) and a made-up vault. Nothing
 * here talks to TickTick: the API is a mock.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notices: { text: string; buttons: { label: string; click: () => void }[]; hidden: boolean }[] = [];
vi.mock('obsidian', () => {
	class Notice {
		readonly entry: { text: string; buttons: { label: string; click: () => void }[]; hidden: boolean };
		readonly messageEl: { createEl: (tag: string, o: { text: string }) => unknown };
		constructor(text: string) {
			this.entry = { text, buttons: [], hidden: false };
			notices.push(this.entry);
			this.messageEl = {
				createEl: (_tag: string, o: { text: string; cls?: string }) => {
					const entry = this.entry;
					return {
						style: {},
						addEventListener: (_name: string, fn: (evt: { stopPropagation(): void }) => void) => {
							entry.buttons.push({ label: o.text, click: () => fn({ stopPropagation() {} }) });
						},
					};
				},
			};
		}
		hide() {
			this.entry.hidden = true;
		}
	}
	return {
		TFile: class TFile {},
		TFolder: class TFolder {},
		Notice,
		Platform: { isDesktop: true, isMacOS: true },
		Modal: class Modal {},
		Setting: class Setting {},
		parseYaml: (s: string) => s,
	};
});
vi.mock('@/ui/settings/settingsstore', () => ({ settingsStore: { set: vi.fn(), subscribe: vi.fn() } }));
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), setLevel: vi.fn() } }));

import { RecordRebuildService } from '@/fork/RecordRebuildService';
import { fakeApp, freshDb, localFile, localProject, localTask, taskLine } from './harness';
import { LIST_PROPERTY } from '@/fork/recordRebuild';
import { TaskModificationDetector } from '@/services/TaskModificationDetector';
import { FolderSyncService } from '@/services/FolderSyncService';
import type TickTickSync from '@/main';
import type { App } from 'obsidian';

const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const withList = (list: string, body = '') => `---\n${LIST_PROPERTY}: ${list}\n---\n${body}`;
const newLine = (title = 'Example') => `- [ ] ${title} #ticktick`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(originalOn = false) {
	const app = fakeApp();
	const plugin = { registerEvent: vi.fn(), originalIsOn: vi.fn(() => originalOn) } as unknown as TickTickSync;
	const service = new RecordRebuildService(app as unknown as App, plugin);
	return { app, plugin, service };
}

describe('third review: RecordRebuildService and the sync paths', () => {
	beforeEach(() => {
		notices.length = 0;
	});

	describe('finding 1: no path sends a held note\'s new tasks', () => {
		it('holds a note adopted with only a fenced example task', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Planting.md', withList('list-1', ['```md', newLine(), '```'].join('\n')));
			await service.run();
			expect(await service.holdsNewTasks('Planting.md')).toBe(true);
		});

		function detectorFor(held: boolean) {
			const createTask = vi.fn(async () => ({ id: 'new-1', projectId: 'list-1', title: 'Example' }));
			const remindHeld = vi.fn();
			const plugin = {
				recordRebuild: { holdsNewTasks: vi.fn(async () => held), remindHeld },
				tickTickRestAPI: { createTask },
				taskParser: {
					hasTickTickId: () => false,
					hasTickTickTag: () => true,
					convertLineToTask: vi.fn(async () => ({ title: 'Example', status: 0 })),
				},
				fileTaskQueries: { getDefaultProjectIdForFilepath: vi.fn(async () => undefined) },
			};
			const detector = new TaskModificationDetector({} as never, plugin as never);
			const fileMap = { getFilePath: () => 'Planting.md' };
			return { detector, fileMap, createTask, remindHeld };
		}

		it('the editor line check (addNewTask) does not send a held note\'s line, and shows the button again', async () => {
			const { detector, fileMap, createTask, remindHeld } = detectorFor(true);
			await detector.addNewTask(newLine(), 3, null, null, fileMap as never);
			expect(createTask).not.toHaveBeenCalled();
			expect(remindHeld).toHaveBeenCalledWith('Planting.md');
		});

		it('a note that is not held still sends as the original does', async () => {
			const { detector, fileMap, createTask, remindHeld } = detectorFor(false);
			// the rest of the original's path is not mocked; only the send matters here
			await detector.addNewTask(newLine(), 3, null, null, fileMap as never);
			expect(createTask).toHaveBeenCalledTimes(1);
			expect(remindHeld).not.toHaveBeenCalled();
		});

		it('the reminder shows the button again, at most every five minutes', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Planting.md', withList('list-1', newLine()));
			await service.run();
			expect(notices.filter((n) => n.text.includes('Planting.md'))).toHaveLength(1);

			service.remindHeld('Planting.md');
			await tick();
			// just shown at start-up: not again yet
			expect(notices.filter((n) => n.text.includes('Planting.md'))).toHaveLength(1);

			const now = Date.now();
			const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60 * 1000);
			service.remindHeld('Planting.md');
			await tick();
			await tick();
			clock.mockRestore();
			const shown = notices.filter((n) => n.text.includes('Planting.md'));
			expect(shown).toHaveLength(2);
			shown[1].buttons[0].click();
			await tick();
			await tick();
			expect(await service.holdsNewTasks('Planting.md')).toBe(false);
		});
	});

	describe('finding 2: a note adopted by its property is never renamed or moved by itself', () => {
		it('marks a note that became the list note only through its property, even when named after the list', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Projects/Garden.md', withList('list-1', taskLine(A)));
			await db.files.put(localFile('Projects/Garden.md'));
			await service.run();
			expect(await db.files.get('Projects/Garden.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true, adoptedFromProperty: true });

			const folders = new FolderSyncService({} as never, {} as never, {} as never);
			expect(await folders.shouldManageFile('Projects/Garden.md')).toBe(false);

			// the next start-up keeps the mark
			await service.run();
			expect((await db.files.get('Projects/Garden.md'))?.adoptedFromProperty).toBe(true);
		});

		it("doesn't mark the plugin's own list note, which this device already had as the list's note", async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Garden.md', withList('list-1'));
			await db.files.put(localFile('Garden.md', 'list-1'));
			await service.run();
			const row = await db.files.get('Garden.md');
			expect(row).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true });
			expect(row?.adoptedFromProperty).toBeUndefined();
			const folders = new FolderSyncService({} as never, {} as never, {} as never);
			expect(await folders.shouldManageFile('Garden.md')).toBe(true);
		});

		it('the user setting the list clears the mark', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('Garden.md', '');
			await db.files.put(localFile('Garden.md', 'list-1', { defaultFromProperty: true, adoptedFromProperty: true }));
			await service.writeListProperty('Garden.md', 'list-1');
			expect((await db.files.get('Garden.md'))?.adoptedFromProperty).toBeUndefined();
		});
	});

	describe('finding 3: the rebuild never exposes a task of an unknown list to silent removal', () => {
		it('leaves the stale record of a task whose list the sync would treat as deleted', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Renamed.md', taskLine(A));
			await db.tasks.put(localTask(A, 'Old name.md', { task: { id: A, projectId: 'list-gone', title: 'Made-up' } as never }));
			await service.run();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Old name.md');
		});

		it("doesn't count a list whose only entry is a gone note (diff check of 03d22b0)", async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('L work.md', taskLine(A));
			await db.files.put(localFile('L.md', 'list-L'));
			await db.tasks.put(localTask(A, 'L.md', { task: { id: A, projectId: 'list-L', title: 'Made-up' } as never }));
			await service.run();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('L.md');
			expect(await db.files.get('L.md')).toBeUndefined();
		});

		it('still repoints a task of a list the sync knows through a note entry', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Renamed.md', taskLine(A));
			app.vault.files.set('Other.md', '');
			await db.files.put(localFile('Other.md', 'list-2'));
			await db.tasks.put(localTask(A, 'Old name.md', { task: { id: A, projectId: 'list-2', title: 'Made-up' } as never }));
			await service.run();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Renamed.md');
		});
	});

	describe('late stand-down: nothing is written while the original is on', () => {
		it('the rebuild, property following and entry clearing do nothing', async () => {
			const db = await freshDb();
			const { app, service } = setup(true);
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Renamed.md', taskLine(A));
			app.vault.files.set('Planting.md', withList('list-1'));
			await db.tasks.put(localTask(A, 'Gone.md'));
			await db.files.put(localFile('Deleted.md'));

			await service.ensureRun();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Gone.md');

			service.index.set('Planting.md', { ids: [], list: 'list-1' });
			service.index.complete = true;
			await service.followListProperties();
			await service.adoptFetchedLists(['list-9']);
			expect(await db.files.get('Planting.md')).toBeUndefined();

			expect(await service.clearGoneEntry('Deleted.md')).toBe(false);
			expect(await db.files.get('Deleted.md')).toBeTruthy();
		});

		it('switching the original off lets the rebuild run again', async () => {
			const db = await freshDb();
			const { app, plugin, service } = setup(true);
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Renamed.md', taskLine(A));
			await db.tasks.put(localTask(A, 'Gone.md'));
			await service.ensureRun();
			(plugin.originalIsOn as unknown as ReturnType<typeof vi.fn>).mockReturnValue(false);
			await service.ensureRun();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Renamed.md');
		});
	});
});
