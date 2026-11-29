/**
 * Brainforest fork: telling the plugin's own list notes from the user's notes.
 *
 * The plugin names a list's note after the list (upstream's file-name rule).
 * A note that is a list's note only through its `tickticksync-project`
 * property, and has another name, is the user's own note: the plugin never
 * renames or moves it by itself.
 */

/** Upstream's rule for a list's note name (ProjectSyncService, FolderSyncService). */
export function listNoteName(listName: string): string {
	return String(listName ?? '').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
}

/** True when the note at `path` is named after the list, as the plugin names its own list notes. */
export function isNamedAfterList(path: string, listName: string | undefined): boolean {
	if (!listName) return false;
	const base = String(path ?? '').split('/').pop()?.replace(/\.md$/i, '') ?? '';
	return base === listNoteName(listName);
}
