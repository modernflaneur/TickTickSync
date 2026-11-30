import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PAUSED_STEPS, PAUSED_TITLE } from '@/fork/identity';

describe('settings tab while the original is on', () => {
	it('says why the plugin is paused and how to switch over', () => {
		expect(PAUSED_TITLE).toContain('original TickTickSync is switched on');
		expect(PAUSED_STEPS.join(' ')).toContain("switch the original TickTickSync off (don't uninstall it)");
	});

	it('is added before the fork stops, so a settings tab always exists', () => {
		const main = readFileSync(resolve(__dirname, '../../main.ts'), 'utf8');
		const load = main.slice(main.indexOf('private async pluginLoad()'));
		const stop = load.indexOf('return;');
		expect(load.indexOf('new PausedSettingTab(')).toBeGreaterThan(-1);
		expect(load.indexOf('new PausedSettingTab(')).toBeLessThan(stop);
		expect(load.indexOf('new TickTickSyncSettingTab(')).toBeGreaterThan(stop);
	});
});
