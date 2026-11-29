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

/** Fields of the original's data.json that are never copied. */
const NOT_COPIED = ['token'] as const;

/**
 * The settings to copy from the original's data.json text, or null when there
 * is nothing usable to copy. The TickTick sign-in token is left out: the fork
 * never writes it anywhere, and the user signs in once in the fork's settings.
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
