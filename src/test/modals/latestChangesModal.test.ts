import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { LatestChangesModal } from '@/modals/LatestChangesModal';

const stub = (): unknown => new Proxy(function () {}, { get: () => stub(), apply: () => stub() });

vi.mock('obsidian', () => ({
	Component: class { load() {} unload() {} },
	MarkdownRenderer: { render: vi.fn() },
	Modal: class {
		titleEl = stub();
		contentEl = stub();
		open() { (this as unknown as LatestChangesModal).onOpen(); }
		close() { (this as unknown as LatestChangesModal).onClose(); }
		onClose() {}
	},
	Setting: class {
		addButton(make: (button: unknown) => void) {
			const button = { buttonEl: stub(), setClass: () => button, setButtonText: () => button,
				onClick: (press: () => void) => { pressed.fn = press; return button; } };
			make(button);
			return this;
		}
	}
}));
const pressed: { fn?: () => void } = {};

describe('LatestChangesModal (loading waits for it)', () => {
	it('lets loading go on when it is closed without the button', () => {
		const done = vi.fn();
		const modal = new LatestChangesModal({} as App, [], done);
		modal.open();
		expect(done).not.toHaveBeenCalled();
		modal.close();
		expect(done.mock.calls).toEqual([[false]]);
	});
	it('answers once when the button is pressed', () => {
		const done = vi.fn();
		new LatestChangesModal({} as App, [], done).open();
		pressed.fn?.();
		expect(done.mock.calls).toEqual([[true]]);
	});
});
