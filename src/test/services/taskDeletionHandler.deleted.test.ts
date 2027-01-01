import { describe, it, expect, vi } from 'vitest';
import { TaskDeletionHandler } from '@/services/TaskDeletionHandler';

vi.mock('obsidian', () => ({
	App: vi.fn(),
	AbstractInputSuggest: class {},
	Modal: class {},
	Notice: vi.fn(),
	Plugin: vi.fn(),
	PluginSettingTab: vi.fn(),
	Setting: vi.fn(),
	TFile: class TFile {},
	TFolder: vi.fn(),
	MarkdownView: vi.fn(),
}));

// Brainforest fork: a line that is gone asks only when its task still lives in TickTick.
describe('tasks missing from a note', () => {
	it('leaves out a task that is already deleted in TickTick', async () => {
		const queries = { getTasksInFile: vi.fn().mockResolvedValue([
			{ taskId: 'gone-there-too', deleted: true },
			{ taskId: 'still-there' },
		]) };
		const handler = Object.create(TaskDeletionHandler.prototype) as unknown as {
			app: unknown;
			fileTaskQueries: unknown;
			findMissingTaskIds(content: string, path: string): Promise<string[]>;
		};
		handler.app = { vault: { getMarkdownFiles: () => [] } };
		handler.fileTaskQueries = queries;
		expect(await handler.findMissingTaskIds('# Kites', 'Kites.md')).toEqual(['still-there']);
	});
});
