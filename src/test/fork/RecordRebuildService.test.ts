import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notices: string[] = [];
vi.mock('obsidian', () => ({
	TFile: class TFile {},
	TFolder: class TFolder {},
	Notice: vi.fn(function (this: unknown, msg: string) { notices.push(msg); }),
	Platform: { isDesktop: true, isMacOS: true },
	Modal: class Modal {},
	Setting: class Setting {},
	parseYaml: (s: string) => s,
}));
vi.mock('@/ui/settings/settingsstore', () => ({ settingsStore: { set: vi.fn(), subscribe: vi.fn() } }));
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), setLevel: vi.fn() } }));

import { RecordRebuildService } from '@/fork/RecordRebuildService';
import { fakeApp, freshDb, localFile, localProject, localTask, taskLine } from './harness';
import { LIST_PROPERTY } from '@/fork/recordRebuild';
import type TickTickSync from '@/main';
import type { App } from 'obsidian';

const A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const B = 'bbbbbbbbbbbbbbbbbbbbbbb2';

function setup() {
	const app = fakeApp();
	const plugin = { registerEvent: vi.fn() } as unknown as TickTickSync;
	const service = new RecordRebuildService(app as unknown as App, plugin);
	return { app, plugin, service };
}

describe('RecordRebuildService (on the real database, fake-indexeddb)', () => {
	beforeEach(() => {
		notices.length = 0;
	});

	it('points tasks at the notes that hold them and leaves the notes unchanged', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('Projects/Garden.md', `# Garden\n${taskLine(A)}`);
		app.vault.files.set('Tasks/Garden.md', '');
		app.vault.files.set('Tasks/Other.md', taskLine(B));
		await db.tasks.bulkPut([localTask(A, 'Tasks/Garden.md'), localTask(B, '')]);
		const before = new Map(app.vault.files);

		const plan = await service.run();

		expect((await db.tasks.get('tt:' + A))?.file).toBe('Projects/Garden.md');
		expect((await db.tasks.get('tt:' + B))?.file).toBe('Tasks/Other.md');
		expect(plan.repoint).toHaveLength(2);
		// the record only: no note text changed, nothing else in the task changed
		expect(app.vault.files).toEqual(before);
		expect((await db.tasks.get('tt:' + A))?.updatedAt).toBe(1000);
		expect(notices).toEqual([]);
	});

	it('keeps the record of a task that is in two notes, and reports it once', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('One.md', taskLine(A));
		app.vault.files.set('Two.md', taskLine(A));
		await db.tasks.put(localTask(A, 'Two.md'));

		const plan = await service.run();

		expect((await db.tasks.get('tt:' + A))?.file).toBe('Two.md');
		expect(plan.clashes).toHaveLength(1);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain('more than one note');
		// the same clash is not announced again in the same session
		await service.run();
		expect(notices).toHaveLength(1);
	});

	it('ignores notes in the backup folder', async () => {
		const db = await freshDb();
		const settings = await import('@/settings');
		settings.updateSettings({ bkupFolder: 'Backups/' });
		const { app, service } = setup();
		app.vault.files.set('Backups/Old.md', taskLine(A));
		app.vault.files.set('Live.md', taskLine(A));
		await db.tasks.put(localTask(A, ''));

		const plan = await service.run();

		expect(plan.clashes).toEqual([]);
		expect((await db.tasks.get('tt:' + A))?.file).toBe('Live.md');
		settings.updateSettings({ bkupFolder: '/' });
	});

	it('runs once per session', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('One.md', taskLine(A));
		await db.tasks.put(localTask(A, ''));
		const spy = vi.spyOn(service, 'run');
		await service.ensureRun();
		await service.ensureRun();
		expect(spy).toHaveBeenCalledTimes(1);
	});

	it('keeps the index in step with note changes, renames and deletes', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('One.md', taskLine(A));
		await db.tasks.put(localTask(A, 'One.md'));
		service.registerEvents();
		await service.run();
		expect(service.noteFor(A)).toEqual({ kind: 'one', path: 'One.md' });

		// a note arrives through vault sync with another copy
		app.vault.files.set('Two.md', taskLine(A));
		app.metadataCache.emitChanged('Two.md');
		expect(service.noteFor(A)).toEqual({ kind: 'clash', paths: ['One.md', 'Two.md'] });
		expect(notices).toHaveLength(1);

		// one copy is removed
		app.vault.files.delete('One.md');
		app.vault.emit('delete', app.vault.file('One.md'));
		expect(service.noteFor(A)).toEqual({ kind: 'one', path: 'Two.md' });

		// the note is renamed
		app.vault.files.set('Folder/Two.md', app.vault.files.get('Two.md')!);
		app.vault.files.delete('Two.md');
		app.vault.emit('rename', app.vault.file('Folder/Two.md'), 'Two.md');
		expect(service.noteFor(A)).toEqual({ kind: 'one', path: 'Folder/Two.md' });
		expect(service.noteFor(B)).toEqual({ kind: 'none' });
	});

	it('knows nothing before the vault has been read', () => {
		const { service } = setup();
		expect(service.noteFor(A)).toEqual({ kind: 'none' });
	});

	it('clears entries of notes that no longer exist, and the tasks recorded in them', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('Moved here.md', taskLine(A));
		await db.files.bulkPut([localFile('Deleted list note.md', 'list-1'), localFile('Deleted plain.md'), localFile('Moved here.md')]);
		await db.tasks.bulkPut([localTask(A, 'Deleted list note.md'), localTask(B, 'Deleted plain.md')]);

		const plan = await service.run();

		expect((await db.files.toArray()).map((f) => f.path)).toEqual(['Moved here.md']);
		expect((await db.tasks.get('tt:' + A))?.file).toBe('Moved here.md');
		expect((await db.tasks.get('tt:' + B))?.file).toBe('');
		expect(plan.dropFiles).toEqual(['Deleted list note.md', 'Deleted plain.md']);
	});

	it('never treats an entry as gone while its file is still on disk', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		// on disk (for example, under another letter case) but not in the vault's list
		app.vault.adapter.exists = async (p: string) => p === 'tasks/list.md';
		await db.files.put(localFile('tasks/list.md', 'list-1'));
		await db.tasks.put(localTask(A, 'tasks/list.md'));

		const plan = await service.run();

		expect(plan.dropFiles).toEqual([]);
		expect((await db.files.get('tasks/list.md'))?.defaultProjectId).toBe('list-1');
		expect((await db.tasks.get('tt:' + A))?.file).toBe('tasks/list.md');
	});

	it('after a delete or rename, removes an old entry only when nothing needs it', async () => {
		const db = await freshDb();
		const { service } = setup();
		await db.files.bulkPut([localFile('Empty.md'), localFile('List.md', 'list-1'), localFile('Holds a task.md')]);
		await db.tasks.put(localTask(A, 'Holds a task.md'));

		expect(await service.clearGoneEntry('Empty.md')).toBe(true);
		expect(await service.clearGoneEntry('List.md')).toBe(false);
		expect(await service.clearGoneEntry('Holds a task.md')).toBe(false);
		expect((await db.files.toArray()).map((f) => f.path).sort()).toEqual(['Holds a task.md', 'List.md']);
	});

	it('keeps the entry of a note that still exists after a rename event', async () => {
		const db = await freshDb();
		const { app, service } = setup();
		app.vault.files.set('Still here.md', '');
		await db.files.put(localFile('Still here.md'));
		expect(await service.clearGoneEntry('Still here.md')).toBe(false);
		expect(await db.files.get('Still here.md')).toBeTruthy();
	});

	describe("a list's default note, kept in the note's property", () => {
		const withList = (list: string, body = '') => `---\n${LIST_PROPERTY}: ${list}\n---\n${body}`;

		it("at start-up, follows the property and stops the list's empty copy being a default note", async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.bulkPut([localProject('list-1', 'Garden'), localProject('list-2', 'Reading')]);
			app.vault.files.set('Projects/Garden.md', withList('list-1', taskLine(A)));
			app.vault.files.set('Tasks/Garden.md', '');
			await db.files.bulkPut([localFile('Tasks/Garden.md', 'list-1'), localFile('Projects/Garden.md')]);
			await db.tasks.put(localTask(A, 'Tasks/Garden.md'));
			const before = new Map(app.vault.files);

			await service.run();

			expect(await db.files.get('Projects/Garden.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true });
			expect((await db.files.get('Tasks/Garden.md'))?.defaultProjectId).toBeUndefined();
			expect((await db.tasks.get('tt:' + A))?.file).toBe('Projects/Garden.md');
			const { getFilepathForProjectId } = new (await import('@/repositories/FileMetadataService')).FileMetadataService();
			expect(await getFilepathForProjectId('list-1')).toBe('Projects/Garden.md');
			expect(app.vault.files).toEqual(before);
		});

		it('keeps both default notes when two notes name one list, and reports it', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('A.md', withList('list-1'));
			app.vault.files.set('B.md', withList('list-1'));
			await db.files.put(localFile('A.md', 'list-1'));

			const plan = await service.run();

			expect(plan.clashes).toEqual([{ kind: 'list', id: 'list-1', paths: ['A.md', 'B.md'], kept: 'A.md' }]);
			expect((await db.files.get('A.md'))?.defaultProjectId).toBe('list-1');
			expect(await db.files.get('B.md')).toBeUndefined();
			expect(notices.some((n) => n.includes('more than one note'))).toBe(true);
		});

		it('while running, follows a property that vault sync brings in or that is removed', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			await db.projects.put(localProject('list-1', 'Garden'));
			app.vault.files.set('P.md', 'plain');
			service.registerEvents();
			await service.run();
			const settle = () => new Promise((resolve) => setTimeout(resolve, 1300));

			app.vault.files.set('P.md', withList('list-1'));
			app.metadataCache.emitChanged('P.md');
			await settle();
			expect(await db.files.get('P.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true });

			app.vault.files.set('P.md', 'property removed');
			app.metadataCache.emitChanged('P.md');
			await settle();
			expect((await db.files.get('P.md'))?.defaultProjectId).toBeUndefined();
		});

		it('writes and removes the property when the user sets the default note', async () => {
			const db = await freshDb();
			const { app, service } = setup();
			app.vault.files.set('P.md', 'text');

			await service.writeListProperty('P.md', 'list-1');
			expect(app.vault.frontmatter.get('P.md')).toEqual({ [LIST_PROPERTY]: 'list-1' });
			expect(await db.files.get('P.md')).toMatchObject({ defaultProjectId: 'list-1', defaultFromProperty: true });

			await service.writeListProperty('P.md', undefined);
			expect(app.vault.frontmatter.get('P.md')).toEqual({});
			expect((await db.files.get('P.md'))?.defaultProjectId).toBeUndefined();
		});

		it("writes the property from this device's record only where one note is the list's default", async () => {
			const db = await freshDb();
			const { app, service } = setup();
			for (const p of ['One.md', 'Two a.md', 'Two b.md', 'Done.md']) app.vault.files.set(p, p === 'Done.md' ? withList('list-4') : '');
			await db.files.bulkPut([localFile('One.md', 'list-1'), localFile('Two a.md', 'list-2'), localFile('Two b.md', 'list-2'), localFile('Done.md', 'list-4'), localFile('Gone.md', 'list-3')]);
			await service.scanVault();

			const { write, skipped } = await service.listPropertiesToWrite();
			expect(write).toEqual([{ path: 'One.md', list: 'list-1' }]);
			expect(skipped).toHaveLength(1);
			expect(await service.writeListPropertiesFromRecord(write)).toEqual({ written: 1, skipped: [] });
			expect(app.fileManager.processFrontMatter).toHaveBeenCalledTimes(1);
		});
	});
});
