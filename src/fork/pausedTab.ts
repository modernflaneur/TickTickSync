import { App, Plugin, PluginSettingTab } from 'obsidian';
import { PAUSED_STEPS, PAUSED_TITLE } from '@/fork/identity';

/** Brainforest fork: the settings tab shown while the original plugin is on. */
export class PausedSettingTab extends PluginSettingTab {
	constructor(app: App, plugin: Plugin) {
		super(app, plugin);
	}

	display(): void {
		this.containerEl.empty();
		this.containerEl.createEl('h3', { text: PAUSED_TITLE });
		for (const line of PAUSED_STEPS) this.containerEl.createEl('p', { text: line });
	}
}
