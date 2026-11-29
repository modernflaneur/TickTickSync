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
import { fakeApp, freshDb, localTask, taskLine } from './harness';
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
});
