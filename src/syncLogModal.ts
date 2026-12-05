import { App, Modal } from "obsidian";
import type { SyncLogEntry } from "./sync/model";

/** What recent syncs changed, newest first. */
export class SyncLogModal extends Modal {
	constructor(app: App, private log: SyncLogEntry[]) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		this.setTitle("Google Tasks sync log");
		if (!this.log.length) {
			contentEl.createEl("p", { text: "No sync has changed anything yet." });
			return;
		}
		for (const entry of this.log) {
			contentEl.createEl("h4", { text: new Date(entry.time).toLocaleString() });
			const ul = contentEl.createEl("ul");
			for (const e of entry.events) ul.createEl("li", { text: e });
			for (const e of entry.errors) ul.createEl("li", { text: `Error: ${e}`, cls: "mod-warning" });
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
