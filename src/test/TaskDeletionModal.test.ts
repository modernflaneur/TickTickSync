import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { getAllProjects } from '@/db/projects';
import { TaskDeletionModal } from '@/modals/TaskDeletionModal';

function element(tag: string, text = '') {
	const node = document.createElement(tag);
	node.textContent = text;
	return Object.assign(node, {
		setText: (value: string) => { node.textContent = value; },
		createEl: (childTag: string, options: { text?: string }) => {
			const child = element(childTag, options.text);
			node.appendChild(child);
			return child;
		}
	});
}

vi.mock('obsidian', () => ({
	Modal: class {
		titleEl = element('div');
		contentEl = element('div');
		open() { (this as unknown as TaskDeletionModal).onOpen(); }
	},
	Setting: class {
		addButton() { return this; }
	}
}));

vi.mock('@/db/projects', () => ({ getAllProjects: vi.fn() }));
vi.mock('@/settings', () => ({ getSettings: () => ({ inboxID: 'inbox', inboxName: 'Inbox' }) }));

describe('TaskDeletionModal', () => {
	it('distinguishes identical titles by cached list and local due day', async () => {
		vi.mocked(getAllProjects).mockResolvedValue([
			{ id: 'orchard', name: 'Orchard' },
			{ id: 'workshop', name: 'Workshop' }
		] as Awaited<ReturnType<typeof getAllProjects>>);
		const items = [
			{ title: 'Inspect sample', task: { projectId: 'orchard', dueDate: new Date(2042, 6, 9, 10).toISOString() } },
			{ title: 'Inspect sample', task: { projectId: 'workshop' } },
			{ title: 'Check spare', task: { projectId: 'inbox' } },
			{ title: 'Check casing' }
		];
		const modal = new TaskDeletionModal({} as App, items, 'fixture', vi.fn());
		void modal.showModal();

		await vi.waitFor(() => {
			const labels = Array.from(modal.contentEl.querySelectorAll('li'), li => li.textContent);
			expect(labels).toEqual([
				'Inspect sample — Orchard — Due 2042-07-09',
				'Inspect sample — Workshop — No due date',
				'Check spare — Inbox — No due date',
				'Check casing — Unknown list — No due date'
			]);
		});
	});
});
