/**
 * Test harness for the Brainforest fork: a made-up vault in memory and the
 * plugin's real database on fake-indexeddb. Nothing here talks to TickTick.
 */
import 'fake-indexeddb/auto';
import { vi } from 'vitest';
import { TFile } from 'obsidian';
import type { LocalFile, LocalProject, LocalTask } from '@/db/schema';

type Handler = (...args: unknown[]) => unknown;

export class FakeVault {
	readonly files = new Map<string, string>();
	readonly frontmatter = new Map<string, Record<string, unknown>>();
	private handlers = new Map<string, Handler[]>();
	readonly configDir = '.obsidian';
	readonly adapter = {
		exists: async (path: string) => this.files.has(path),
		read: async (path: string) => {
			const text = this.files.get(path);
			if (text === undefined) throw new Error('missing ' + path);
			return text;
		},
	};

	file(path: string): TFile {
		const f = new (TFile as unknown as new () => TFile)();
		Object.assign(f, { path, extension: path.split('.').pop() ?? '', basename: path.split('/').pop()?.replace(/\.md$/, '') ?? '' });
		return f;
	}

	getMarkdownFiles(): TFile[] {
		return [...this.files.keys()].filter((p) => p.endsWith('.md')).sort().map((p) => this.file(p));
	}

	getAbstractFileByPath(path: string): TFile | null {
		return this.files.has(path) ? this.file(path) : null;
	}

	async cachedRead(file: TFile): Promise<string> {
		return this.files.get(file.path) ?? '';
	}

	on(name: string, handler: Handler) {
		this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
		return { name };
	}

	emit(name: string, ...args: unknown[]) {
		for (const h of this.handlers.get(name) ?? []) h(...args);
	}
}

export class FakeMetadataCache {
	private handlers: Handler[] = [];
	constructor(private readonly vault: FakeVault) {}
	on(_name: string, handler: Handler) {
		this.handlers.push(handler);
		return { name: _name };
	}
	getFileCache(file: TFile) {
		const fm = this.vault.frontmatter.get(file.path);
		return fm ? { frontmatter: fm } : {};
	}
	emitChanged(path: string) {
		const file = this.vault.file(path);
		for (const h of this.handlers) h(file, this.vault.files.get(path) ?? '', this.getFileCache(file));
	}
}

export function fakeApp() {
	const vault = new FakeVault();
	const metadataCache = new FakeMetadataCache(vault);
	const fileManager = {
		processFrontMatter: vi.fn(async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
			const fm = { ...(vault.frontmatter.get(file.path) ?? {}) };
			fn(fm);
			vault.frontmatter.set(file.path, fm);
		}),
	};
	return { vault, metadataCache, fileManager };
}

/**
 * The plugin's database, opened through its own initDB() on fake-indexeddb,
 * with the record tables emptied for the next test.
 */
export async function freshDb() {
	const settings = await import('@/settings');
	settings.updateSettings({ vaultName: 'ForkTestVault-', devices: [], bkupFolder: '/' });
	const dexie = await import('@/db/dexie');
	await dexie.initDB();
	await Promise.all([dexie.db.tasks.clear(), dexie.db.files.clear(), dexie.db.projects.clear()]);
	return dexie.db;
}

export function localTask(taskId: string, file: string, extra: Partial<LocalTask> = {}): LocalTask {
	return {
		localId: `tt:${taskId}`,
		taskId,
		task: { id: taskId, projectId: 'list-1', title: 'Made-up task ' + taskId } as LocalTask['task'],
		updatedAt: 1000,
		lastVaultSync: 1000,
		file,
		source: 'ticktick',
		...extra,
	};
}

export function localFile(path: string, defaultProjectId?: string, extra: Partial<LocalFile> = {}): LocalFile {
	return { path, defaultProjectId, ...extra };
}

export function localProject(id: string, name: string): LocalProject {
	return { id, project: { id, name } as LocalProject['project'] };
}

export const taskLine = (id: string, title = 'Task') => `- [ ] ${title} #ticktick %%[ticktick_id:: ${id}]%%`;
