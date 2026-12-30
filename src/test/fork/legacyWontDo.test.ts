/**
 * Brainforest fork: after an update from 2.0.16, scanning notes sends nothing
 * to TickTick for a task nobody edited, and an unticked box never cancels a
 * task. 2.0.16 wrote a won't-do task as `[ ] … ✅ date` and kept its date under
 * the "done" key of the record.
 *
 * The detector, date handling, line parser, note map, file writer and record
 * are the plugin's own (on fake-indexeddb); only the vault and the TickTick API
 * are stand-ins. All tasks are made up.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type TickTickSync from '@/main';
import type { ITask } from '@/api/types/Task';
import type { LocalTask } from '@/db/schema';
import { DateMan } from '@/dateMan';
import { FileOperation } from '@/fileOperation';
import { FileTaskQueries } from '@/repositories/FileTaskQueries';
import { TaskRepository } from '@/repositories/TaskRepository';
import { FileChangeHandlerService } from '@/services/FileChangeHandlerService';
import { TagService } from '@/services/TagService';
import { TaskModificationDetector } from '@/services/TaskModificationDetector';
import { VaultSyncCoordinator } from '@/services/VaultSyncCoordinator';
import { updateSettings } from '@/settings';
import { resolveTaskConflict } from '@/sync/conflicts';
import { TaskParser } from '@/taskParser';
import log from '@/utils/logger';
import { fakeApp, freshDb } from './harness';

vi.mock('obsidian', async (load) => ({ ...await load<Record<string, unknown>>(), Platform: { isDesktop: true, isMacOS: true } }));
// The settings screens (reached through main) are not under test.
vi.mock('@/main', () => ({ default: class {} }));
vi.mock('@/ui/settings/settingsstore', () => ({ settingsStore: { set: vi.fn(), subscribe: vi.fn() } }));
vi.mock('@/utils/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const NOTE = 'Lists/Garden.md';
const LIST = 'list-1';
const DONE_AT = '2026-11-09T10:15:00.000+0000';
const READS = new Set(['getTaskById']);

const dates = new DateMan();
const day = (iso: string) => dates.utcToLocal(iso).split(' ')[0];

type Row = { id: string; title: string; status: number; parentId?: string; tabs?: number; completedTime?: string };

/** The line 2.0.16 wrote: only `[x]` and `[ ]`, and always ✅ for the date. */
function oldLine({ id, title, status, tabs = 0, completedTime = DONE_AT }: Row, tick = '✅'): string {
	const date = status === 0 ? '' : ` ${tick} ${day(completedTime)}`;
	return `${'\t'.repeat(tabs)}- [${status > 0 ? 'x' : ' '}] ${title} #ticktick %%[ticktick_id:: ${id}]%%${date}`;
}

/** The record 2.0.16 saved: the date under completedTime, whatever the status. */
async function oldRecord(row: Row, lineHash: string | undefined): Promise<LocalTask> {
	const { id, title, status, parentId = '', completedTime = DONE_AT } = row;
	const closed = status !== 0;
	const task = {
		id, title, status, parentId, projectId: LIST, content: '', desc: '', items: [], childIds: [], tags: ['ticktick'],
		priority: 0, progress: 0, deleted: 0, sortOrder: -5, reminder: '', reminders: [], repeatFlag: '', isAllDay: true,
		modifiedTime: completedTime, completedTime: closed ? completedTime : undefined, dueDate: '', startDate: '', lineHash,
		dateHolder: {
			cancelled_date: null, createdTime: null, dueDate: null, scheduled_date: null, startDate: null, isAllDay: true,
			completedTime: closed
				? { hasATime: true, date: day(completedTime), time: dates.utcToLocal(completedTime).split(' ')[1], isoDate: completedTime, emoji: '✅' }
				: null,
		},
	} as unknown as ITask;
	return { localId: `tt:${id}`, taskId: id, task, updatedAt: 1000, lastVaultSync: 1000, file: NOTE, source: 'ticktick' };
}

async function setUp(rows: Row[], options: { staleHash?: boolean; file?: string } = {}) {
	const db = await freshDb();
	await db.tags.clear();
	await db.files.put({ path: NOTE, defaultProjectId: LIST });
	await db.projects.put({ id: LIST, project: { id: LIST, name: 'Garden' } } as never);
	updateSettings({
		taskLinksInObsidian: 'noLink', fileLinksInTickTick: 'noLink', defaultProjectId: LIST, inboxID: 'inbox',
		SyncTag: '', SyncProject: '', keepProjectFolders: false, token: 'made-up',
	} as never);

	// Every API method is a stand-in; anything that is not a read is recorded.
	const sent: string[] = [];
	const updates: ITask[] = [];
	const api = new Proxy({}, {
		get: (_t, name: string) => name === 'then' ? undefined : async (...args: unknown[]) => {
			if (!READS.has(name)) sent.push(name);
			if (name === 'updateTask') {
				updates.push(structuredClone(args[0]) as ITask);
				return { ...(args[0] as ITask) };
			}
			if (name === 'createTask') return { ...(args[0] as ITask), id: 'new-1' };
			return true;
		},
	});

	const app = fakeApp();
	const vault = app.vault as unknown as Record<string, unknown> & typeof app.vault;
	vault.read = async (file: { path: string }) => app.vault.files.get(file.path) ?? '';
	vault.process = async (file: { path: string }, fn: (text: string) => string) => {
		const text = fn(app.vault.files.get(file.path) ?? '');
		app.vault.files.set(file.path, text);
		return text;
	};
	Object.assign(app, { workspace: { getActiveFile: () => null, activeEditor: null, getActiveViewOfType: () => null } });

	const plugin = { app, lastLines: new Map(), saveSettings: vi.fn(), tickTickRestAPI: api } as Record<string, unknown>;
	const asPlugin = plugin as unknown as TickTickSync;
	const tagService = new TagService();
	await tagService.saveTags([{ name: 'ticktick', label: 'ticktick' }] as never);
	const detector = new TaskModificationDetector(app as never, asPlugin);
	Object.assign(plugin, {
		tagService,
		dateMan: new DateMan(),
		taskParser: new TaskParser(app as never, asPlugin),
		taskRepository: new TaskRepository(),
		fileTaskQueries: new FileTaskQueries(),
		fileOperation: new FileOperation(app as never, asPlugin),
		taskModificationDetector: detector,
	});
	const changes = new FileChangeHandlerService(asPlugin);
	const vaultSync = new VaultSyncCoordinator(app as never, asPlugin);

	const lines = rows.map((row) => oldLine(row));
	app.vault.files.set(NOTE, lines.join('\n'));
	for (let i = 0; i < rows.length; i++) {
		const hash = options.staleHash ? 'hash-of-an-older-line' : await asPlugin.taskParser.getLineHash(lines[i]);
		await db.tasks.put({ ...await oldRecord(rows[i], hash), file: options.file ?? NOTE });
	}

	return {
		db, sent, updates,
		text: () => app.vault.files.get(NOTE) ?? '',
		setText: (text: string) => void app.vault.files.set(NOTE, text),
		scan: () => detector.checkFileForModifications(NOTE),
		scanForNew: () => detector.checkFileForNewTasks(NOTE),
		/** The user edits a line in the editor and moves the cursor away. */
		edit: async (index: number, change: (line: string) => string) => {
			const all = (app.vault.files.get(NOTE) ?? '').split('\n');
			all[index] = change(all[index]);
			app.vault.files.set(NOTE, all.join('\n'));
			await changes.lineModifiedTaskCheck(NOTE, all[index], index);
		},
		writeNotes: () => vaultSync.syncVaultWithDatabase(),
		saved: async (id: string) => (await db.tasks.where('taskId').equals(id).first())!,
	};
}

const PARENT: Row = { id: 'aaaaaaaaaaaaaaaaaaaaaaa1', title: 'Plant bulbs', status: 0 };
const WONT_DO: Row = { id: 'aaaaaaaaaaaaaaaaaaaaaaa2', title: 'Buy a gnome', status: -1 };
const CHILD: Row = { id: 'aaaaaaaaaaaaaaaaaaaaaaa3', title: 'Paint the fence', status: -1, parentId: PARENT.id, tabs: 1 };
const DONE: Row = { id: 'aaaaaaaaaaaaaaaaaaaaaaa4', title: 'Rake leaves', status: 2 };
const ROWS = [PARENT, CHILD, WONT_DO, DONE];
const repaired = (row: Row) => oldLine(row, '❌').replace('- [ ]', '- [-]');
const REPAIRED_NOTE = [oldLine(PARENT), repaired(CHILD), repaired(WONT_DO), oldLine(DONE)].join('\n');

beforeEach(() => vi.clearAllMocks());
// A scan catches and logs its errors: without this, one that broke off would pass as "sent nothing".
afterEach(() => expect(vi.mocked(log.error).mock.calls).toEqual([]));

describe("a note written by 2.0.16 that holds won't-do tasks", () => {
	// The second and third times are on another day than UTC's in some time zones.
	it.each([DONE_AT, '2026-11-08T23:30:00.000+0000', '2026-11-09T00:30:00.000+0000'])('repairs the lines once and sends nothing, however often it is scanned (completed %s)', async (completedTime) => {
		const s = await setUp(ROWS.map((row) => ({ ...row, completedTime })));
		const fixed = REPAIRED_NOTE.replaceAll(day(DONE_AT), day(completedTime));
		for (let i = 0; i < 4; i++) {
			await s.scan();
			expect(s.text()).toBe(fixed);
			await s.writeNotes();
			expect(s.text()).toBe(fixed);
		}
		expect(s.sent).toEqual([]);
	});

	it('saves the repaired line in the record, with the date under the matching key and its time kept', async () => {
		const s = await setUp(ROWS);
		await s.scan();
		for (const row of [CHILD, WONT_DO]) {
			const { task, file } = await s.saved(row.id);
			expect(task.status).toBe(-1);
			expect(task.completedTime).toBe(DONE_AT);
			expect(task.dateHolder.completedTime).toBeNull();
			expect(task.dateHolder.cancelled_date).toMatchObject({ date: day(DONE_AT), emoji: '❌', isoDate: DONE_AT });
			expect(task.lineHash).toBe(await new TaskParser(null as never, null as never).getLineHash(repaired(row)));
			expect(file).toBe(NOTE);
		}
	});

	it('keeps the time of the last real change, so a change made in TickTick meanwhile still arrives', async () => {
		const s = await setUp(ROWS);
		await s.scan();
		const saved = await s.saved(WONT_DO.id);
		expect(saved.updatedAt).toBe(1000);
		const remote = { ...saved, task: { ...saved.task, status: 0 }, updatedAt: 2000 };
		expect(resolveTaskConflict(saved, remote).winner).toBe('remote');
	});

	it('sends nothing when the saved line hash is missing or older than the line', async () => {
		const s = await setUp(ROWS, { staleHash: true });
		for (let i = 0; i < 3; i++) {
			await s.scan();
			await s.writeNotes();
		}
		expect(s.sent).toEqual([]);
		expect(s.text()).toBe(REPAIRED_NOTE);
		expect((await s.saved(WONT_DO.id)).task.completedTime).toBe(DONE_AT);
	});

	it('sends nothing when the record names no note yet', async () => {
		const s = await setUp([WONT_DO], { file: '' });
		for (let i = 0; i < 2; i++) {
			await s.scan();
			await s.writeNotes();
		}
		expect(s.sent).toEqual([]);
		expect((await s.saved(WONT_DO.id)).file).toBe(NOTE);
		expect(s.text()).toBe(repaired(WONT_DO));
	});

	it('sends nothing while another device on 2.0.16 keeps putting the old lines back', async () => {
		const s = await setUp(ROWS);
		const old = s.text();
		for (let i = 0; i < 4; i++) {
			s.setText(old);
			await s.scan();
			expect(s.text()).toBe(REPAIRED_NOTE);
			await s.scan();
			await s.writeNotes();
		}
		expect(s.sent).toEqual([]);
		expect((await s.saved(CHILD.id)).task).toMatchObject({ status: -1, completedTime: DONE_AT });
	});

	it("sends nothing when the cursor passes over an old line, before or after it was repaired once", async () => {
		const s = await setUp(ROWS);
		const old = s.text();
		await s.edit(2, (line) => line);
		s.setText(old);
		await s.edit(2, (line) => line);
		await s.edit(1, (line) => line);
		expect(s.sent).toEqual([]);
		expect(s.text()).toBe(REPAIRED_NOTE);
	});

	it('sends nothing when the repaired line arrives from another device before the record is repaired', async () => {
		const s = await setUp(ROWS);
		s.setText(REPAIRED_NOTE);
		await s.scan();
		await s.scan();
		expect(s.sent).toEqual([]);
	});

	it("keeps a won't-do task won't do when its old line gets a new title", async () => {
		const s = await setUp(ROWS);
		await s.edit(2, (line) => line.replace('a gnome', 'two gnomes'));
		expect(s.sent).toEqual(['updateTask']);
		expect(s.updates[0]).toMatchObject({ title: 'Buy two gnomes', status: -1, completedTime: DONE_AT });
		await s.scan();
		await s.writeNotes();
		await s.scan();
		expect(s.sent).toEqual(['updateTask']);
		expect(s.text()).toContain(repaired(WONT_DO).replace('a gnome', 'two gnomes'));
	});

	it('still sends a cancelled date the user changes', async () => {
		const s = await setUp(ROWS);
		await s.scan();
		await s.edit(2, (line) => line.replace(/❌ .*/, '❌ 2026-11-20'));
		expect(s.sent).toEqual(['updateTask']);
	});
});

describe('unticking a box by typing', () => {
	it('reopens a done task and sends only that', async () => {
		const s = await setUp(ROWS);
		await s.edit(3, (line) => line.replace('[x]', '[ ]'));
		expect(s.sent).toEqual(['OpenTask']);
		expect((await s.saved(DONE.id)).task.status).toBe(0);
		await s.scan();
		await s.writeNotes();
		await s.scan();
		expect(s.sent).toEqual(['OpenTask']);
		expect(s.text().split('\n')[3]).toBe(oldLine({ ...DONE, status: 0 }));
	});

	it('leaves an open task open when its line gets a done date', async () => {
		const s = await setUp(ROWS);
		await s.edit(0, (line) => `${line} ✅ 2026-11-09`);
		expect(s.sent).toEqual([]);
		expect((await s.saved(PARENT.id)).task).toMatchObject({ status: 0, completedTime: '' });
	});

	it('sends only the new title when a done date and a new title are typed on an open task', async () => {
		const s = await setUp(ROWS);
		await s.edit(0, (line) => `${line.replace('bulbs', 'tulips')} ✅ 2026-11-09`);
		expect(s.sent).toEqual(['updateTask']);
		expect(s.updates[0]).toMatchObject({ title: 'Plant tulips', status: 0, completedTime: '' });
	});

	it('sends nothing for the same line when a scan meets it, and puts the note right from TickTick', async () => {
		const s = await setUp(ROWS);
		s.setText(s.text().replace('[x]', '[ ]').replace('%%\n', '%% ✅ 2026-11-09\n'));
		await s.scan();
		await s.writeNotes();
		await s.scan();
		expect(s.sent).toEqual([]);
		expect(s.text()).toBe(REPAIRED_NOTE);
	});

	it("reopens a won't-do task when [-] … ❌ becomes [ ] … ❌", async () => {
		const s = await setUp(ROWS);
		await s.scan();
		await s.edit(2, (line) => line.replace('[-]', '[ ]'));
		expect(s.sent).toEqual(['OpenTask']);
	});

	it("still cancels a task when the box is typed as [-]", async () => {
		const s = await setUp(ROWS);
		await s.edit(0, (line) => line.replace('[ ]', '[-]'));
		expect(s.sent).toEqual(['AbandonTask']);
	});

	it("does not create a new unticked line with a done date as won't do", async () => {
		const s = await setUp([]);
		s.setText('- [ ] Sweep the path #ticktick ✅ 2026-11-09');
		await s.scanForNew();
		expect(s.sent).toEqual(['createTask']);
		expect((await s.saved('new-1')).task.status).toBe(0);
	});
});

describe('comparing completion dates', () => {
	const at = (date: string, emoji: string) => ({ hasATime: false, date, time: '', isoDate: `${date}T00:00:00.000+0000`, emoji });
	const make = (status: number, key: string, date: string) => ({
		status, dateHolder: { ...dates.getEmptydateHolder(), [key]: at(date, key === 'cancelled_date' ? '❌' : '✅') },
	}) as unknown as ITask;

	it.each([-1, 2])('reads ✅ and ❌ as one date when both sides have status %s', (status) => {
		const [tick, cross] = [make(status, 'completedTime', '2026-11-09'), make(status, 'cancelled_date', '2026-11-09')];
		expect(dates.areDatesChanged(tick, cross)).toBe(false);
		expect(dates.areDatesChanged(cross, tick)).toBe(false);
		expect(dates.areDatesChanged(cross, make(status, 'completedTime', '2026-11-10'))).toBe(true);
		expect(dates.areDatesChanged(cross, { status, dateHolder: dates.getEmptydateHolder() } as unknown as ITask)).toBe(true);
	});
});
