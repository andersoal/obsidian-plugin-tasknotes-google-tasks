import { App, Modal, Setting } from "obsidian";
import type { DecidedParentAction, PendingSubtaskDecision } from "./sync/model";

type Question = PendingSubtaskDecision & { id: string };

const CHOICES: Record<PendingSubtaskDecision["kind"], [DecidedParentAction, string][]> = {
	complete: [
		["google", "Complete its subtasks too (Google's default)"],
		["unnest", "Move open subtasks to the top level, then complete it"],
		["hold", "Keep it open in Google until its subtasks are done"],
	],
	delete: [
		["google", "Delete its subtasks too (Google's default)"],
		["unnest", "Move its subtasks to the top level, then delete it"],
	],
};

/** Asks what to do with a parent's subtasks; each answer is applied at the next sync. */
export class SubtaskDecisionModal extends Modal {
	private answered = false;

	constructor(
		app: App,
		private questions: Question[],
		private onAnswer: (id: string, answer: DecidedParentAction) => Promise<void>,
		private onAnsweredClose: () => void,
	) {
		super(app);
	}

	onOpen() {
		this.setTitle("Google Tasks: what about the subtasks?");
		this.contentEl.createEl("p", {
			text: "These tasks have subtasks in Google. Google applies a completion or deletion to a parent's subtasks too, so nothing has been sent yet.",
		});
		for (const q of this.questions) {
			const row = this.contentEl.createDiv();
			new Setting(row).setName(q.title).setDesc(q.kind === "complete" ? "You completed this task in Obsidian." : "You deleted this task's note in Obsidian.").setHeading();
			for (const [answer, label] of CHOICES[q.kind]) {
				new Setting(row).setName(label).addButton((b) => b.setButtonText("Choose").onClick(async () => {
					await this.onAnswer(q.id, answer);
					this.answered = true;
					row.remove();
					if (!this.contentEl.querySelector("div")) this.close();
				}));
			}
		}
	}

	onClose() {
		this.contentEl.empty();
		if (this.answered) this.onAnsweredClose();
	}
}
