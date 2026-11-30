/**
 * Brainforest fork: what this fork needs to live beside the original plugin.
 *
 * The fork has its own plugin id, so Obsidian's updater never swaps it back to
 * the original. Two things follow from that:
 *  - its data.json is a new, empty file, so on first load the settings are
 *    copied from the original's data.json (without the sign-in token);
 *  - both plugins open the same database (it is named after the vault, not
 *    after the plugin id), so the fork must not run while the original does.
 */

/** The original plugin's id. */
export const ORIGINAL_PLUGIN_ID = 'tickticksync';

/**
 * Fields of the original's data.json that are never copied: the sign-in token,
 * and the user name and password that versions before 1.0.10 kept (upstream's
 * migration deletes them, but only after the copy would have been saved).
 */
const NOT_COPIED = ['token', 'password', 'username'] as const;

/**
 * The settings to copy from the original's data.json text, or null when there
 * is nothing usable to copy. The TickTick sign-in token (and a legacy user
 * name and password) are left out: the fork never writes them anywhere, and
 * the user signs in once in the fork's settings.
 * Everything else is kept as saved, including `version`, so the fork does not
 * run the original's data migrations a second time.
 */
export function settingsFromOriginal(text: string | null | undefined): Record<string, unknown> | null {
	if (!text) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
	const copy: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
	for (const key of NOT_COPIED) delete copy[key];
	if (Object.keys(copy).length === 0) return null;
	return copy;
}

/** Path of the original's data.json inside the vault's config folder. */
export function originalDataPath(configDir: string): string {
	return `${configDir}/plugins/${ORIGINAL_PLUGIN_ID}/data.json`;
}

/**
 * True when the original plugin is switched on in this vault. The fork is not
 * itself the original when its own id differs.
 */
export function originalIsEnabled(ownId: string, enabledPlugins: { has(id: string): boolean } | undefined): boolean {
	if (ownId === ORIGINAL_PLUGIN_ID) return false;
	return !!enabledPlugins?.has(ORIGINAL_PLUGIN_ID);
}

/** Reading and writing the fork's own data.json. */
export interface SettingsFile {
	load(): Promise<Record<string, unknown> | null | undefined>;
	save(data: Record<string, unknown>): Promise<void>;
}

/**
 * The first-load copy of the original's settings is saved only while the
 * fork's own data.json is still empty, or still holds what this copy wrote.
 * The file is read again just before each write, because vault sync can bring
 * in the fork's settings from the other device at any moment: settings that
 * arrived never get overwritten (`lost` is then true).
 *
 * Obsidian has no compare-and-write for data.json, so a read and a write are
 * always two steps. To keep vault sync out of that gap, the copy waits while
 * Obsidian Sync is busy (`syncBusy`, up to `maxWaits` waits), and the read
 * and the write run only once it is idle, with nothing in between but the
 * read itself; if Sync became busy during the read, it reads again.
 */
export class FirstLoadCopy {
	private lastSaved: string | null = null;
	lost = false;

	constructor(
		private readonly file: SettingsFile,
		private readonly syncBusy: () => boolean = () => false,
		private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
		private readonly maxWaits = 120,
	) {}

	/** Save, unless other settings are there now. True when saved. */
	async save(data: Record<string, unknown>): Promise<boolean> {
		if (this.lost) return false;
		let waits = 0;
		for (;;) {
			while (this.syncBusy() && waits < this.maxWaits) {
				waits++;
				await this.wait(500);
			}
			const onDisk = await this.file.load();
			if (onDisk !== null && onDisk !== undefined && JSON.stringify(onDisk) !== this.lastSaved) {
				this.lost = true;
				return false;
			}
			// Sync started while the file was read: read again once it is idle
			if (this.syncBusy() && waits < this.maxWaits) continue;
			await this.file.save(data);
			this.lastSaved = JSON.stringify(data);
			return true;
		}
	}
}

/**
 * Checked before each sync and each event the fork acts on, not only at
 * start-up: if the original is switched on while the fork runs, the fork
 * stops acting (both open one database). The warning is shown once.
 */
export class StandDown {
	private warned = false;

	constructor(private readonly ownId: string, private readonly enabledPlugins: () => { has(id: string): boolean } | undefined, private readonly warn: () => void) {}

	/** True while the original is on; the fork must then do nothing. */
	now(): boolean {
		const on = originalIsEnabled(this.ownId, this.enabledPlugins());
		if (on && !this.warned) {
			this.warned = true;
			this.warn();
		}
		if (!on) this.warned = false;
		return on;
	}
}

/**
 * Brainforest fork: what the settings tab says while the original plugin is
 * switched on. The full settings stay hidden then (both plugins share one
 * database), but the tab itself is always there, so the user can see why.
 */
export const PAUSED_TITLE = 'Paused: the original TickTickSync is switched on';
export const PAUSED_STEPS = [
	'This plugin and the original share one task record, so only one of them may run.',
	'To use this one: open Community plugins, switch the original TickTickSync off (don\'t uninstall it), then switch this plugin off and on again.',
	'Its settings, including the TickTick sign-in, then appear here.',
];
