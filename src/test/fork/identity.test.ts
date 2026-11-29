import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ORIGINAL_PLUGIN_ID, originalDataPath, originalIsEnabled, settingsFromOriginal } from '@/fork/identity';

// Made-up values only. The token value is a placeholder, not a real sign-in.
const ORIGINAL = {
	version: '2.0.15',
	token: 'placeholder-not-a-real-token',
	baseURL: 'ticktick.com',
	TickTickTasksFilePath: 'Tasks',
	bkupFolder: 'Backups',
	automaticSynchronizationInterval: 300,
	devices: [{ deviceId: 'dev-1', deviceLabel: 'Test Mac' }],
};

describe('fork identity', () => {
	it('has its own plugin id and name in manifest.json', () => {
		const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../manifest.json'), 'utf8'));
		expect(manifest.id).toBe('tickticksync-brainforest');
		expect(manifest.name).toBe('TickTickSync (Brainforest)');
		expect(manifest.id).not.toBe(ORIGINAL_PLUGIN_ID);
	});

	it('copies every setting except the sign-in token', () => {
		const copy = settingsFromOriginal(JSON.stringify(ORIGINAL));
		expect(copy).not.toBeNull();
		expect(copy).not.toHaveProperty('token');
		expect(JSON.stringify(copy)).not.toContain('placeholder-not-a-real-token');
		const { token: _token, ...rest } = ORIGINAL;
		expect(copy).toEqual(rest);
	});

	it('keeps the original version so its migrations do not run twice', () => {
		expect(settingsFromOriginal(JSON.stringify(ORIGINAL))?.version).toBe('2.0.15');
	});

	it('does not change the parsed original', () => {
		const text = JSON.stringify(ORIGINAL);
		settingsFromOriginal(text);
		expect(JSON.parse(text).token).toBe(ORIGINAL.token);
	});

	it('returns null for missing, broken or empty data', () => {
		expect(settingsFromOriginal(null)).toBeNull();
		expect(settingsFromOriginal('')).toBeNull();
		expect(settingsFromOriginal('{not json')).toBeNull();
		expect(settingsFromOriginal('[]')).toBeNull();
		expect(settingsFromOriginal('"text"')).toBeNull();
		expect(settingsFromOriginal('{}')).toBeNull();
		expect(settingsFromOriginal(JSON.stringify({ token: 'x' }))).toBeNull();
	});

	it("reads the original's data.json from its own plugin folder", () => {
		expect(originalDataPath('.obsidian')).toBe('.obsidian/plugins/tickticksync/data.json');
	});

	it('stands down while the original is switched on', () => {
		expect(originalIsEnabled('tickticksync-brainforest', new Set(['tickticksync']))).toBe(true);
		expect(originalIsEnabled('tickticksync-brainforest', new Set(['other']))).toBe(false);
		expect(originalIsEnabled('tickticksync-brainforest', undefined)).toBe(false);
		// a build that kept the original id never blocks itself
		expect(originalIsEnabled('tickticksync', new Set(['tickticksync']))).toBe(false);
	});
});
