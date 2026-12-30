import type { ITask } from '@/api/types/Task';
import { TASK_STATUS, checkboxCharacterFromLineText, isCancelledStatus } from '@/taskStatus';

/**
 * Brainforest fork: what an unticked box with a completion date means.
 *
 * Upstream's parser reads every `[ ] … ✅ date` as "won't do", because versions
 * up to 2.0.16 wrote won't-do tasks that way. That is only true when the saved
 * task already is "won't do". For any other task the box was unticked and the
 * date left behind, so the task is open. Only `[-]` marks a task as won't do.
 *
 * Corrects `lineTask` and returns:
 * - `wont-do`: an old won't-do line; the status stays -1;
 * - `open`: the task is open and its leftover date was dropped;
 * - `null`: not such a line, nothing changed.
 */
export function settleUntickedLine(lineText: string, lineTask: ITask, savedTask?: ITask): 'wont-do' | 'open' | null {
	if (checkboxCharacterFromLineText(lineText) !== ' ' || !isCancelledStatus(lineTask.status)) {
		return null;
	}
	// 2.0.16 only ever wrote ✅. With ❌ alone, a `[-]` box was unticked.
	if (savedTask && isCancelledStatus(savedTask.status) && lineTask.dateHolder?.completedTime) {
		return 'wont-do';
	}
	lineTask.status = TASK_STATUS.OPEN;
	lineTask.completedTime = '';
	if (lineTask.dateHolder) {
		lineTask.dateHolder = withoutCompletionDates(lineTask.dateHolder);
	}
	return 'open';
}

export function withoutCompletionDates(dates: ITask['dateHolder']): ITask['dateHolder'] {
	return { ...dates, completedTime: null, cancelled_date: null };
}

/** An old won't-do line shows only the day: keep the saved completion time, as ❌. */
export function keepSavedCompletion(lineTask: ITask, savedTask: ITask): void {
	lineTask.completedTime = savedTask.completedTime;
	lineTask.dateHolder = {
		...lineTask.dateHolder,
		completedTime: null,
		cancelled_date: savedTask.dateHolder?.cancelled_date ?? null,
	};
}
