/**
 * Brainforest fork: fixes from the second review (29 November), on the
 * plugin's real database (fake-indexeddb) and a made-up vault. Nothing here
 * talks to TickTick.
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
const newLine = (title = 'New made-up task') => `- [ ] ${title} #ticktick`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
	const app = fakeApp();
	const plugin = { registerEvent: vi.fn() } as unknown as TickTickSync;
	const service = new RecordRebuildService(app as unknown as App, plugin);
	return { app, plugin, service };
}

describe('review fixes: RecordRebuildService', () => {
	beforeEach(() => {
		notices.length = 0;
	});

	describe('finding 1: a note made a list note by its property holds its new tasks', () => {
		it('at start-up: holds them, asks with a button, and lets them go only when pressed', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Planting.md', withList('list-1', [newLine(), newLine('Second')].join('\n')));

			await service.run();

			expect(await db.files.get('Planting.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true, heldNewTasks: true });
			expect(await service.holdsNewTasks('Planting.md')).toBe(true);
			const asked = notices.find((n) => n.text.includes('Planting.md'));
			expect(asked?.text).toContain('2 task(s)');
			expect(asked?.buttons.map((b) => b.label)).toEqual(['Send them to TickTick']);

			// asked once per session
			await service.followListProperties();
			expect(notices.filter((n) => n.text.includes('Planting.md'))).toHaveLength(1);

			asked!.buttons[0].click();
			await tick();
			await tick();
			expect(asked!.hidden).toBe(true);
			expect(await service.holdsNewTasks('Planting.md')).toBe(false);
			// the next start-up doesn't hold them again: the note already is the list's note
			await service.run();
			expect(await service.holdsNewTasks('Planting.md')).toBe(false);
		});

		it('a property arriving while the plugin runs holds them too', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Planting.md', newLine());
			await service.run();
			expect(await db.files.get('Planting.md')).toBeUndefined();

			app.vault.files.set('Planting.md', withList('list-1', newLine()));
			service.index.set('Planting.md', (await import('@/fork/recordRebuild')).readNote(app.vault.files.get('Planting.md')!));
			await service.followListProperties();
			expect(await service.holdsNewTasks('Planting.md')).toBe(true);
		});

		it('lets a held note go once it has no new task lines left, and the user setting the list clears it', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('Done.md', withList('list-1', taskLine(A)));
			await db.files.put({ ...localFile('Done.md', 'list-1', { defaultFromProperty: true }), heldNewTasks: true });
			await service.run();
			expect(await service.holdsNewTasks('Done.md')).toBe(false);

			app.vault.files.set('Held.md', newLine());
			await db.files.put({ ...localFile('Held.md', 'list-2'), heldNewTasks: true });
			await service.writeListProperty('Held.md', 'list-2');
			expect(await service.holdsNewTasks('Held.md')).toBe(false);
		});

		it('the full-file check does not send a held note\'s tasks', async () => {
			const createTask = vi.fn();
			const plugin = {
				recordRebuild: { holdsNewTasks: vi.fn(async (p: string) => p === 'Planting.md') },
				tickTickRestAPI: { createTask },
				fileTaskQueries: { getDefaultProjectForFile: vi.fn() },
			};
			const { TFile } = await import('obsidian');
			const app = { vault: { getAbstractFileByPath: () => new (TFile as unknown as new () => object)() } };
			const detector = new TaskModificationDetector(app as never, plugin as never);
			expect(await detector.checkFileForNewTasks('Planting.md')).toBe(false);
			expect(plugin.fileTaskQueries.getDefaultProjectForFile).not.toHaveBeenCalled();
			expect(createTask).not.toHaveBeenCalled();
		});
	});

	describe('finding 2: a renamed note with a deleted task', () => {
		it('keeps the record and the old entry, so the line is not removed without the plugin asking', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('New name.md', taskLine(A));
			await db.files.bulkPut([localFile('Old name.md'), localFile('New name.md')]);
			await db.tasks.put(localTask(A, 'Old name.md', { deleted: true }));

			await service.run();

			expect((await db.tasks.get('tt:' + A))?.file).toBe('Old name.md');
			expect(await db.files.get('Old name.md')).toBeTruthy();
		});
	});

	describe('finding 2: a user note that is a list note by its property is never moved by folder layout', () => {
		it('is user-managed unless it is named after its list', async () => {
			const db = await freshDb();
			await db.projects.put(localProject('list-1', 'Garden'));
			await db.files.bulkPut([
				localFile('Projects/Planting.md', 'list-1', { defaultFromProperty: true }),
				localFile('Tasks/Garden.md', 'list-1', { defaultFromProperty: true }),
				localFile('Tasks/Plain.md', 'list-1'),
			]);
			const folders = new FolderSyncService({} as never, {} as never, {} as never);
			expect(await folders.shouldManageFile('Projects/Planting.md')).toBe(false);
			expect(await folders.shouldManageFile('Tasks/Garden.md')).toBe(true);
			expect(await folders.shouldManageFile('Tasks/Plain.md')).toBe(true);
		});
	});

	describe('finding 3: a fresh device adopts property notes for lists it has just fetched', () => {
		it('makes the named note the list note before the plugin creates one', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('Planting.md', withList('list-1', taskLine(A)));
			// a fresh device: no lists known at start-up, so the property can't be used yet
			await service.run();
			expect(await db.files.get('Planting.md')).toBeUndefined();

			await service.adoptFetchedLists(['list-1']);
			expect(await db.files.get('Planting.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true });
		});

		it('does nothing when every fetched list is already known', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			await service.run();
			app.vault.files.set('Late.md', withList('list-1'));
			service.index.set('Late.md', { ids: [], list: 'list-1' });
			await service.adoptFetchedLists(['list-1']);
			expect(await db.files.get('Late.md')).toBeUndefined();
		});
	});

	describe('finding 4: the index counts only when every note was read', () => {
		it('leaves the record as it was when a note cannot be read, and tries again next time', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('Good.md', taskLine(A));
			app.vault.files.set('Broken.md', '');
			await db.tasks.put(localTask(A, 'Gone.md'));
			const read = app.vault.cachedRead.bind(app.vault);
			const failing = vi.spyOn(app.vault, 'cachedRead').mockImplementation(async (file) => {
				if (file.path === 'Broken.md') throw new Error('cannot read');
				return read(file);
			});

			await service.ensureRun();

			expect(service.index.complete).toBe(false);
			expect(service.unreadable).toEqual(['Broken.md']);
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Gone.md');
			expect(service.noteFor(A)).toEqual({ kind: 'none' });
			expect(notices.some((n) => n.text.includes('could not be read'))).toBe(true);

			failing.mockRestore();
			await service.ensureRun();
			expect(service.index.complete).toBe(true);
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Good.md');
		});

		it('reads a note again when it changed during the scan', async () => {
			await freshDb();
			const { app, service } = setup();
			service.registerEvents();
			app.vault.files.set('A.md', '');
			app.vault.files.set('B.md', '');
			const read = app.vault.cachedRead.bind(app.vault);
			let once = false;
			vi.spyOn(app.vault, 'cachedRead').mockImplementation(async (file) => {
				const text = await read(file);
				if (file.path === 'B.md' && !once) {
					once = true;
					// A.md (already read) gets a task while the scan is still running
					app.vault.files.set('A.md', taskLine(A));
					app.metadataCache.emitChanged('A.md');
				}
				return text;
			});

			await service.scanVault();

			expect(service.index.complete).toBe(true);
			expect(service.noteFor(A)).toEqual({ kind: 'one', path: 'A.md' });
		});
	});

	describe('finding 5: write list properties writes only what the dialog showed', () => {
		it('skips a note whose default changed while the dialog was open', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('A.md', '');
			app.vault.files.set('B.md', '');
			await db.files.put(localFile('A.md', 'list-1'));
			await service.scanVault();
			const { write } = await service.listPropertiesToWrite();
			expect(write).toEqual([{ path: 'A.md', list: 'list-1' }]);

			// meanwhile the list gets a second default note on this device
			await db.files.put(localFile('B.md', 'list-1'));
			const result = await service.writeListPropertiesFromRecord(write);

			expect(result.written).toBe(0);
			expect(result.skipped).toHaveLength(1);
			expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled();
		});

		it('never writes to a note that the dialog did not show', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('A.md', '');
			app.vault.files.set('B.md', '');
			await db.files.put(localFile('A.md', 'list-1'));
			await service.scanVault();
			const { write } = await service.listPropertiesToWrite();

			// the default moves from A to B while the dialog is open
			await db.files.put(localFile('A.md'));
			await db.files.put(localFile('B.md', 'list-1'));
			await service.writeListPropertiesFromRecord(write);

			expect(app.fileManager.processFrontMatter).not.toHaveBeenCalled();
			expect(app.vault.frontmatter.get('B.md')).toBeUndefined();
		});
	});
});
