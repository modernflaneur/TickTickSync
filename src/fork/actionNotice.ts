/**
 * Brainforest fork: a Notice that stays until it is dismissed, with one button.
 * The button is the user's go for something the fork never does on its own
 * (sending held tasks to TickTick, renaming a note).
 */
import { Notice } from 'obsidian';
import log from '@/utils/logger';

export function actionNotice(message: string, label: string, onClick: () => unknown): Notice {
	const notice = new Notice(message, 0);
	const holder = notice as unknown as { messageEl?: HTMLElement; noticeEl?: HTMLElement };
	const el = holder.messageEl ?? holder.noticeEl;
	if (el && typeof el.createEl === 'function') {
		const button = el.createEl('button', { text: label, cls: 'tts-fork-notice-button' });
		button.addEventListener('click', (evt: Event) => {
			evt.stopPropagation();
			notice.hide();
			Promise.resolve()
				.then(onClick)
				.catch((error) => log.warn(`"${label}" failed`, error instanceof Error ? error.message : String(error)));
		});
	}
	return notice;
}
