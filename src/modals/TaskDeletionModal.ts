import { App, Modal, Setting } from 'obsidian';
import type { ITask } from '@/api/types/Task';
import { DateMan } from '@/dateMan';
import { getAllProjects } from '@/db/projects';
import { getSettings } from '@/settings';
import log from '@/utils/logger';


export interface DeletionItem {
	title: string;
	filePath?: string;
	task?: Partial<Pick<ITask, 'projectId' | 'dueDate' | 'dateHolder'>>;
}

export class TaskDeletionModal extends Modal {
	title = 'Task Deletion Confirmation';

	message = 'The following Task(s) will be deleted because: ';
	cancelLabel = 'Cancel';
	confirmLabel = 'Confirm Deletion';
	items: DeletionItem [] = [];
	result!: boolean;
	reason: string;
	onSubmit: (result: boolean) => void;
	resolvePromise!: (value: (PromiseLike<boolean> | boolean)) => void;
	private projectNames = new Map<string, string>();
	private dateMan = new DateMan();

	constructor(app: App, items: DeletionItem[], reason: string, onSubmit: (result: boolean) => void) {
		super(app);
		this.items = items;
		this.reason = reason;

		this.onSubmit = onSubmit;
	}

	/**
	 * Called automatically by the Modal class when modal is opened.
	 */
	onOpen() {
		const { titleEl, contentEl } = this;

		titleEl.setText(this.title);

		contentEl.createEl('p', { text: `${this.message}${this.reason}` });

		// Group items by filePath
		const groupedItems: Record<string, DeletionItem[]> = {};
		this.items.forEach(item => {
			const path = item.filePath || 'Unknown File';
			if (!groupedItems[path]) {
				groupedItems[path] = [];
			}
			groupedItems[path].push(item);
		});

		for (const [filePath, items] of Object.entries(groupedItems)) {
			if (filePath !== 'Unknown File' || Object.keys(groupedItems).length > 1) {
				contentEl.createEl('strong', { text: filePath, attr: { style: 'display: block; margin-top: 10px;' } });
			}
			const unorderedList = contentEl.createEl('ul', { attr: { style: 'margin-top: 5px;' } });
			items.forEach(({ title, task }) => {
				const list = this.projectNames.get(task?.projectId ?? '') || 'Unknown list';
				let dueDay = task?.dateHolder?.dueDate?.date;
				if (!dueDay && task?.dueDate && !Number.isNaN(Date.parse(task.dueDate))) {
					dueDay = /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)
						? task.dueDate
						: this.dateMan.utcToLocal(task.dueDate).split(' ')[0];
				}
				const dueLabel = dueDay ? `Due ${dueDay}` : 'No due date';
				unorderedList.createEl('li', { text: `${title} — ${list} — ${dueLabel}` });
			});
		}


		new Setting(contentEl).addButton(cancelBtn => {
			cancelBtn.setClass('ts_button');
			cancelBtn.setButtonText(this.cancelLabel);
			cancelBtn.onClick(() => {
				this.result = false;
				this.onSubmit(this.result);
				this.close();
			});
		})
			.addButton(confirmBtn => {
				confirmBtn.setClass('ts_button');
				confirmBtn.buttonEl.addClass('mod-destructive');
				confirmBtn.setButtonText(this.confirmLabel);
				confirmBtn.onClick(() => {
					this.result = true;
					this.onSubmit(this.result);
					this.close();

				});
			});

	}

	/**
	 * Called automatically by the Modal class when modal is closed.
	 */
	onClose() {
		this.titleEl.empty();
		this.contentEl.empty();
		super.onClose();
		this.resolvePromise(this.result);
	}

	public async showModal(): Promise<boolean> {
		const projects = await getAllProjects().catch((error: unknown) => {
			log.warn('Could not read cached lists for the deletion confirmation:', error);
			return [];
		});
		this.projectNames = new Map(projects.map(project => [project.id, project.name]));
		const { inboxID, inboxName } = getSettings();
		if (inboxID && !this.projectNames.has(inboxID)) {
			this.projectNames.set(inboxID, inboxName || 'Inbox');
		}
		return new Promise(resolve => {
			this.resolvePromise = resolve;
			this.open();
		});
	}
}
