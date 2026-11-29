/**
 * Brainforest fork: a plain yes-or-no question before the plugin edits notes.
 */
import { App, Modal, Setting } from 'obsidian';

export class ConfirmModal extends Modal {
	private result = false;
	private resolve?: (value: boolean) => void;

	constructor(app: App, private readonly heading: string, private readonly lines: string[], private readonly confirmLabel: string) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.heading);
		for (const line of this.lines) this.contentEl.createEl('p', { text: line });
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) => b.setButtonText(this.confirmLabel).setCta().onClick(() => {
				this.result = true;
				this.close();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
		this.resolve?.(this.result);
	}

	ask(): Promise<boolean> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}
}
