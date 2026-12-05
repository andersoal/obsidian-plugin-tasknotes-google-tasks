import { App, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { DEFAULT_KEYCHAIN_NAMES, toSecretId } from "./keychainNames";
import type TaskNotesGoogleTasksPlugin from "./main";
import { errorMessage } from "./util";
import { DEFAULT_SETTINGS, TaskNotesFallback } from "./settings";
import { getTaskNotesSettings, resolveConfig } from "./tasknotes/config";
import { TaskNoteRepository } from "./tasknotes/repository";
import { SyncLogModal } from "./syncLogModal";
import { MAX_LISTS_PER_SYNC } from "./sync/lists";
import { normaliseContext, SYNC_LOG_LIMIT } from "./sync/model";

export class SettingsTab extends PluginSettingTab {
	constructor(app: App, private plugin: TaskNotesGoogleTasksPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		// Many buttons rebuild the whole screen. Emptying it scrolls to the top, so put it back.
		const scroller = this.scrollParent();
		const scrollTop = scroller.scrollTop;
		containerEl.empty();
		containerEl.addClass("tngt-settings"); // makes the texts selectable, see styles.css
		this.accountSection(containerEl);
		this.syncSection(containerEl);
		this.listsSection(containerEl);
		this.behaviourSection(containerEl);
		this.taskNotesSection(containerEl);
		this.advancedSection(containerEl);
		scroller.scrollTop = scrollTop;
	}

	/** The element that scrolls the settings. It is an ancestor of containerEl, not containerEl itself. */
	private scrollParent(): HTMLElement {
		for (let e: HTMLElement | null = this.containerEl; e; e = e.parentElement) {
			const y = getComputedStyle(e).overflowY;
			if ((y === "auto" || y === "scroll") && e.scrollHeight > e.clientHeight) return e;
		}
		return this.containerEl;
	}

	private get s() {
		return this.plugin.settings;
	}

	private get secrets() {
		return this.plugin.secrets;
	}

	private save = async () => {
		await this.plugin.saveSettings();
	};

	private saveSecrets = async () => {
		await this.plugin.saveSecrets();
	};

	private accountSection(el: HTMLElement) {
		new Setting(el).setName("Google account").setHeading();
		el.createEl("p", {
			cls: "setting-item-description",
			text: "Create an OAuth client of type “Desktop app” in Google Cloud Console with the Google Tasks API enabled, then paste its ID and secret here. See the README for step-by-step instructions.",
		});
		new Setting(el)
			.setName("Secrets storage")
			.setDesc("Where the client secret and sign-in tokens below are kept, never in data.json. \"secrets.json\" is a plain file next to data.json: Obsidian Sync, git or any file backup moves it, so sign-in follows you to another device — but it sits unencrypted on disk. \"Obsidian Keychain\" (Settings → Keychain) is encrypted by your operating system, but is per-device: it will NOT follow you to another computer or mobile, so you'd sign in again there. Switching moves what's already saved to the other place.")
			.addDropdown((d) => {
				d.addOption("file", "secrets.json (file, syncs)");
				// The Keychain API needs Obsidian 1.11.4. Without it, offer no Keychain (but keep showing it if the vault already uses it).
				if (this.app.secretStorage || this.s.secretsBackend === "os") d.addOption("os", this.app.secretStorage ? "Obsidian Keychain (encrypted, per-device)" : "Obsidian Keychain (needs Obsidian 1.11.4 or newer)");
				d.setValue(this.s.secretsBackend).onChange(async (v) => {
					if (v === "os" && !this.app.secretStorage) {
						new Notice("The Keychain needs Obsidian 1.11.4 or newer.");
						return this.display();
					}
					await this.plugin.setSecretsBackend(v as "file" | "os");
					this.display();
				});
			});
		if (this.s.secretsBackend === "os") this.keychainFields(el);
		else {
			new Setting(el).setName("OAuth client ID").addText((t) =>
				t.setPlaceholder("…apps.googleusercontent.com").setValue(this.secrets.clientId).onChange(async (v) => {
					this.secrets.clientId = v.trim();
					await this.saveSecrets();
				}));
			new Setting(el).setName("OAuth client secret").addText((t) => {
				t.inputEl.type = "password";
				t.setValue(this.secrets.clientSecret).onChange(async (v) => {
					this.secrets.clientSecret = v.trim();
					await this.saveSecrets();
				});
			});
		}
		const signedIn = !!this.secrets.tokens;
		const ended = signedIn && this.plugin.signInEnded;
		const pending = this.plugin.signInPending;
		new Setting(el)
			.setName(pending ? "Waiting for Google" : ended ? "Sign-in ended" : signedIn ? "Signed in" : "Not signed in")
			.setDesc(pending
				? "Finish signing in in your browser. If you closed the Google window, cancel and start again."
				: ended
				? "Google ended your sign-in, so automatic syncs are paused. Sign in again. The notice that appeared when it ended gives the likely cause."
				: signedIn ? "This vault can access your Google Tasks." : "Sign in to allow syncing. Requires the desktop app.")
			.addButton((b) =>
				pending
					? b.setButtonText("Cancel sign-in").onClick(() => this.plugin.cancelSignIn())
					: signedIn && !ended
					? b.setButtonText("Sign out").onClick(async () => {
						await this.plugin.signOut();
						this.display();
					})
					: b.setButtonText("Sign in").setCta().onClick(async () => {
						const done = this.plugin.signIn();
						this.display(); // now shows the Cancel button
						await done;
						this.display();
					}));
	}

	/** Keychain mode: pick the client ID and secret entries, as in BRAT, and name the entry that holds the tokens. */
	private keychainFields(el: HTMLElement) {
		const n = this.s.keychainNames;
		// The Link… dialog has no way to suggest a name, so the hint shows one to copy.
		const hint = (what: string, suggestion: string, chosen: string) => createFragment((f) => {
			f.appendText(`Pick or create the Keychain entry that holds your ${what}. `);
			f.appendText(chosen ? "Selected: " : "None selected. ");
			if (chosen) f.createEl("code", { text: chosen });
			if (chosen && !this.app.secretStorage?.getSecret(chosen)) f.appendText(" (empty: pick the entry or give it a value)");
			f.appendText(chosen ? ". Suggested name for a new entry: " : "Suggested name for a new entry: ");
			const code = f.createEl("code", { text: suggestion, cls: "tngt-copy", attr: { title: "Click to copy" } });
			code.addEventListener("click", () => {
				void navigator.clipboard.writeText(suggestion).then(() => new Notice(`Copied ${suggestion}`));
			});
		});
		const picker = (name: string, desc: DocumentFragment, key: "clientId" | "clientSecret") =>
			new Setting(el).setName(name).setDesc(desc).addComponent((c) =>
				new SecretComponent(this.app, c).setValue(n[key]).onChange(async (id) => {
					await this.plugin.setKeychainName(key, id ?? "");
					this.display();
				}));
		picker("OAuth client ID", hint("client ID", DEFAULT_KEYCHAIN_NAMES.clientId, n.clientId), "clientId");
		picker("OAuth client secret", hint("client secret", DEFAULT_KEYCHAIN_NAMES.clientSecret, n.clientSecret), "clientSecret");
		const inFile = this.s.tokensLocation === "file";
		new Setting(el)
			.setName("Sign-in tokens")
			.setDesc(inFile
				? "The tokens are in secrets.json, unencrypted. The vault syncs them to your other devices, so a phone can use the sign-in you made on the desktop. Anyone who reads that file can use your Google Tasks."
				: "The tokens are in the Keychain, encrypted and on this device only. Another device must sign in on its own, and a phone cannot, because sign-in needs the desktop app.")
			.addDropdown((d) => d
				.addOption("keychain", "Keychain (this device)")
				.addOption("file", "secrets.json (syncs, unencrypted)")
				.setValue(this.s.tokensLocation)
				.onChange(async (v) => {
					try { await this.plugin.setTokensLocation(v as "keychain" | "file"); }
					catch (e) { new Notice(`Could not move the tokens: ${errorMessage(e)}`, 10_000); }
					this.display();
				}));
		if (inFile) return;
		new Setting(el)
			.setName("Sign-in entry name")
			.setDesc("The Keychain entry where the plugin keeps your sign-in tokens. Use a different name to keep a second sign-in, for example another Google account. Letters, digits and dashes only. Entries stay in the Keychain when you change the name.")
			.addText((t) => {
				t.setValue(n.tokens);
				t.inputEl.addEventListener("change", async () => {
					const id = toSecretId(t.getValue());
					if (!id) {
						new Notice("Give the sign-in entry a name.");
						t.setValue(this.s.keychainNames.tokens);
						return;
					}
					await this.plugin.setKeychainName("tokens", id);
					this.display();
				});
			});
	}

	private syncSection(el: HTMLElement) {
		new Setting(el).setName("Sync").setHeading();
		const here = this.plugin.hostname;
		const chosen = this.s.syncHost.trim();
		const status = !chosen
			? "Every device syncs automatically."
			: chosen === here ? "This computer is the one that syncs automatically." : `Only ${chosen} syncs automatically. This device doesn't.`;
		new Setting(el)
			.setName("Only sync automatically on")
			.setDesc(`${status} If the vault is open on several devices, pick one computer so only it syncs on its own. Leave blank for every device. Manual syncs (command, ribbon, Sync now) work everywhere. This device: ${here ?? "a mobile device, which has no hostname"}.`)
			.addText((t) =>
				t.setPlaceholder("Any device").setValue(this.s.syncHost).onChange(async (v) => {
					await this.plugin.setSyncHost(v.trim(), true);
				}))
			.addButton((b) => {
				b.setButtonText("Use this computer").setDisabled(!here || chosen === here).onClick(async () => {
					if (!here) return;
					await this.plugin.setSyncHost(here);
					this.display();
				});
			});
		new Setting(el).setName("Sync automatically").addToggle((t) =>
			t.setValue(this.s.autoSync).onChange(async (v) => {
				this.s.autoSync = v;
				await this.save();
				this.plugin.restartInterval();
			}));
		new Setting(el)
			.setName("Sync interval (minutes)")
			.setDesc(`Default ${DEFAULT_SETTINGS.syncIntervalMinutes}.`)
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "1";
				t.setValue(String(this.s.syncIntervalMinutes)).onChange(async (v) => {
					const n = Number(v);
					if (!Number.isFinite(n) || n < 1) return;
					this.s.syncIntervalMinutes = n;
					await this.save();
					this.plugin.restartInterval();
				});
			});
		new Setting(el)
			.setName("Sync when tasks change")
			.setDesc("Sync a few seconds after a task note is created, edited, renamed or deleted, instead of waiting for the next interval.")
			.addToggle((t) =>
				t.setValue(this.s.syncOnChange).onChange(async (v) => {
					this.s.syncOnChange = v;
					await this.save();
				}));
		new Setting(el).setName("Sync when Obsidian starts").addToggle((t) =>
			t.setValue(this.s.syncOnStartup).onChange(async (v) => {
				this.s.syncOnStartup = v;
				await this.save();
			}));
		new Setting(el)
			.setName("Show last sync time in status bar")
			.setDesc("Shown only on a device that syncs automatically. Also available as the \"Toggle status bar sync time\" command.")
			.addToggle((t) =>
				t.setValue(this.s.showStatusBar).onChange(async (v) => {
					await this.plugin.setStatusBarVisible(v);
				}));
		new Setting(el)
			.setName("Sync now")
			.setDesc(this.plugin.lastSync ? `Last sync on this device: ${new Date(this.plugin.lastSync).toLocaleString()}` : "Never synced on this device.")
			.addButton((b) => b.setButtonText("Sync").onClick(async () => {
				await this.plugin.sync(true);
				this.display();
			}));
	}

	private listsSection(el: HTMLElement) {
		new Setting(el).setName("Lists and contexts").setHeading();
		el.createEl("p", {
			cls: "setting-item-description",
			text: "Each synced Google Tasks list needs exactly one TaskNotes context, and each context maps to one list. Tasks are synced only if they have a mapped context. A Google task can only be in one list, so if a note has several mapped contexts, the first one decides the list; the others stay on the note. The list of available lists is filled in when you sign in or sync.",
		});
		new Setting(el).setName("Refresh lists from Google").addButton((b) =>
			b.setButtonText("Refresh").setDisabled(!this.secrets.tokens).onClick(async () => {
				await this.plugin.refreshLists();
				this.display();
			}));

		if (this.s.listMappings.length === 0) {
			el.createEl("p", { cls: "tngt-empty", text: "No lists yet. Sign in, then refresh or sync." });
		}
		this.listCreation(el);

		const counts = new Map<string, number>();
		for (const m of this.s.listMappings) {
			const c = m.context.trim().replace(/^@/, "");
			if (m.enabled && c) counts.set(c, (counts.get(c) ?? 0) + 1);
		}

		for (const m of this.s.listMappings) {
			const ctx = m.context.trim().replace(/^@/, "");
			const problems: string[] = [];
			if (!m.present) problems.push("List no longer exists in Google Tasks.");
			if (m.enabled && !ctx) problems.push("Needs a context to sync.");
			if (m.enabled && ctx && (counts.get(ctx) ?? 0) > 1) problems.push(`Context “${ctx}” is used by another list.`);
			const setting = new Setting(el)
				.setName(m.listTitle)
				.setDesc(problems.join(" ") || (m.enabled ? `Syncs with context “${ctx}”.` : "Not synced."))
				.addText((t) =>
					t.setPlaceholder("context").setValue(m.context).onChange(async (v) => {
						m.context = v.trim().replace(/^@/, "");
						await this.save();
					}))
				.addToggle((t) =>
					t.setTooltip("Sync this list").setValue(m.enabled).onChange(async (v) => {
						m.enabled = v;
						await this.save();
						this.display();
					}));
			if (problems.length) setting.descEl.addClass("tngt-warning");
			if (!m.present) {
				setting.addExtraButton((b) => b.setIcon("trash").setTooltip("Forget this list").onClick(async () => {
					this.s.listMappings = this.s.listMappings.filter((x) => x !== m);
					await this.save();
					this.display();
				}));
			}
		}

		this.unmappedContexts(el);
	}

	private newPlan = { context: "", title: "" };

	/** Automatic creation, and the lists planned for creation. A list can have another name than its context. */
	private listCreation(el: HTMLElement) {
		new Setting(el)
			.setName("Create missing lists automatically")
			.setDesc(`Off by default. When on, each sync creates the lists under Lists to create, and a list for every context on your notes that has no list, named like the context. It creates at most ${MAX_LISTS_PER_SYNC} per sync. A typo in a context creates a stray list, and the plugin never deletes lists.`)
			.addToggle((t) => t.setValue(this.s.createListsAutomatically).onChange(async (v) => {
				this.s.createListsAutomatically = v;
				await this.save();
			}));
		const planned = this.s.listsToCreate;
		new Setting(el)
			.setName("Lists to create")
			.setDesc("Plan a new Google list. Put the Google list name on the left and the TaskNotes context on the right, as in the lists below. The context is the value of the contexts property in your notes. The two can differ. Adding a row creates nothing. Click Create now, or turn on automatic creation above so that each sync creates the planned lists.")
			.addButton((b) => b.setButtonText("Create now").setDisabled(!this.secrets.tokens || planned.length === 0).onClick(async () => {
				await this.plugin.createPlannedLists();
				this.display();
			}));
		for (const [i, p] of planned.entries()) {
			const title = p.title.trim() || p.context;
			new Setting(el).setClass("tngt-indent")
				.setName(title)
				.setDesc(`${this.s.createListsAutomatically ? "The next sync creates" : "Not created yet. Create now creates"} the Google list “${title}” and maps it to the context “${p.context}”.`)
				.addText((t) => t.setPlaceholder("context").setValue(p.context).onChange(async (v) => {
					p.context = v.trim().replace(/^@/, "");
					await this.save();
				}))
				.addButton((b) => b.setButtonText("Remove").onClick(async () => {
					planned.splice(i, 1);
					await this.save();
					this.display();
				}));
		}
		new Setting(el).setClass("tngt-indent")
			.setName("New list")
			.setDesc("Left: the name of the Google list to create. Right: the TaskNotes context for it.")
			.addText((t) => t.setPlaceholder("Google list name").setValue(this.newPlan.title).onChange((v) => { this.newPlan.title = v; }))
			.addText((t) => t.setPlaceholder("context").setValue(this.newPlan.context).onChange((v) => { this.newPlan.context = v; }))
			.addButton((b) => b.setButtonText("Add").onClick(async () => {
				const context = normaliseContext(this.newPlan.context);
				if (!context) return void new Notice("Give the context a name.");
				if (planned.some((p) => normaliseContext(p.context) === context)) return void new Notice(`The context "${context}" is already planned.`);
				planned.push({ context, title: this.newPlan.title.trim() });
				this.newPlan = { context: "", title: "" };
				await this.save();
				this.display();
			}));
	}

	/** Contexts used in the vault that no list maps to, with a button to create a matching list. */
	private unmappedContexts(el: HTMLElement) {
		const cfg = resolveConfig(this.app, this.s);
		const repo = new TaskNoteRepository(this.app, cfg, this.s.idProperty, this.s.listIdProperty, this.s.linksProperty);
		const mapped = new Set(this.s.listMappings.filter((m) => m.enabled).map((m) => m.context.trim()));
		const used = new Set([...repo.usedContexts()].filter((c) => !mapped.has(c)));
		if (used.size === 0) return;
		new Setting(el)
			.setName("Contexts without a list")
			.setDesc("Tasks with only these contexts are not synced. Create a Google Tasks list for a context, or map it to an existing list above.");
		for (const ctx of [...used].sort()) {
			new Setting(el).setName(ctx).setClass("tngt-indent").addButton((b) =>
				b.setButtonText("Create list in Google").setDisabled(!this.secrets.tokens).onClick(async () => {
					try {
						const list = await this.plugin.api.createTaskList(ctx);
						this.s.listMappings.push({ listId: list.id, listTitle: list.title, context: ctx, enabled: true, present: true });
						await this.save();
						new Notice(`Created Google Tasks list “${ctx}”.`);
						this.display();
					} catch (e) {
						new Notice(`Could not create list: ${errorMessage(e)}`, 10_000);
					}
				}));
		}
	}

	private behaviourSection(el: HTMLElement) {
		new Setting(el).setName("Behaviour").setHeading();
		new Setting(el)
			.setName("Google Tasks date")
			.setDesc("Google's API exposes one date per task: the date it's scheduled for. The deadline shown in Google Tasks isn't available to plugins. Choose which TaskNotes date it maps to.")
			.addDropdown((d) => d
				.addOption("due-or-scheduled", "Due date, or scheduled date if there's no due date")
				.addOption("due", "Due date only")
				.addOption("scheduled", "Scheduled date only")
				.setValue(this.s.dateMapping)
				.onChange(async (v) => {
					this.s.dateMapping = v as typeof this.s.dateMapping;
					await this.save();
				}));
		new Setting(el)
			.setName("Sync note body")
			.setDesc("Sync the note body with the Google task's notes (Google limits notes to 8192 characters).")
			.addToggle((t) => t.setValue(this.s.syncBody).onChange(async (v) => {
				this.s.syncBody = v;
				await this.save();
			}));
		new Setting(el)
			.setName("When both sides changed")
			.setDesc("If a task was edited in Obsidian and in Google since the last sync, which version is kept. The other side's edits are overwritten.")
			.addDropdown((d) => d
				.addOption("newest", "Most recently modified side wins")
				.addOption("obsidian", "Obsidian always wins")
				.addOption("google", "Google always wins")
				.setValue(this.s.conflictPolicy)
				.onChange(async (v) => {
					this.s.conflictPolicy = v as typeof this.s.conflictPolicy;
					await this.save();
				}));
		new Setting(el)
			.setName("Order tasks in Google by priority")
			.setDesc("Sort each synced list in Google, and the subtasks under each parent, by TaskNotes priority (highest first), then by date (soonest first, undated last). Obsidian then owns the order: reordering by hand in Google is undone at the next sync. Completed tasks aren't moved, and tasks that exist only in Google stay at the bottom.")
			.addToggle((t) => t.setValue(this.s.orderByPriority).onChange(async (v) => {
				this.s.orderByPriority = v;
				await this.save();
			}));
		new Setting(el)
			.setName("Headings to exclude from sync")
			.setDesc("Comma-separated heading titles (e.g. from a daily-note or planner plugin) whose sections are left out of what's sent to Google — for example Plan, Daybook. If a note is still over Google's 8192-character limit after that, the sync for it is skipped with an error instead of being cut off; edit the note and sync again.")
			.addText((t) => t.setValue(this.s.excludeHeadings).onChange(async (v) => {
				this.s.excludeHeadings = v;
				await this.save();
			}));
		new Setting(el)
			.setName("Synced section heading")
			.setDesc("If set, only this section (first match, any heading level — e.g. Task Description) is sent to Google; the rest of the note is never synced. Takes priority over \"Headings to exclude from sync\" above. Leave empty to sync the whole body as before.")
			.addText((t) => t.setValue(this.s.sectionHeading).onChange(async (v) => {
				this.s.sectionHeading = v;
				await this.save();
			}));
		new Setting(el)
			.setName("Propagate deletions")
			.setDesc("Deleting a synced task on one side deletes it on the other (notes go to Obsidian's trash). When off, the pair is simply unlinked.")
			.addToggle((t) => t.setValue(this.s.propagateDeletions).onChange(async (v) => {
				this.s.propagateDeletions = v;
				await this.save();
				this.display();
			}));
		if (this.s.propagateDeletions) new Setting(el)
			.setName("When a synced note is deleted in Obsidian")
			.setDesc("Delete its Google task, or mark it completed so it stays in Google's completed list. A completed task is never re-imported. Either way, the deletion safety net applies.")
			.addDropdown((d) => d
				.addOption("delete", "Delete the Google task")
				.addOption("complete", "Complete the Google task")
				.setValue(this.s.remoteDeleteAction)
				.onChange(async (v) => {
					this.s.remoteDeleteAction = v as typeof this.s.remoteDeleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName("Include completed tasks when linking")
			.setDesc("Also import completed Google tasks, and export completed task notes, that have never been synced.")
			.addToggle((t) => t.setValue(this.s.includeCompletedOnLink).onChange(async (v) => {
				this.s.includeCompletedOnLink = v;
				await this.save();
			}));
		this.subtasksSection(el);
	}

	/** Each option marked "(Google's default)" is what Google itself does, and is the default here too. */
	private subtasksSection(el: HTMLElement) {
		new Setting(el).setName("Subtasks").setHeading();
		new Setting(el)
			.setName("Subtask links")
			.setDesc("TaskNotes shows a task as a subtask when its Projects property links to the parent task's note. Google → Obsidian: a Google subtask's note gets that link; links are only ever added, and nothing goes back to Google. Both ways: also, the first link to a synced task in the same list makes it the parent in Google, removing it moves the task to the top level, and a nesting change in Google updates the links. Google's existing nesting is adopted the first time, never overwritten. Google allows one level, so deeper or cross-list links stay Obsidian-only. The link mode never changes Google's nesting by itself otherwise: only the options below do, and only if you pick one that isn't Google's default.")
			.addDropdown((d) => d
				.addOption("off", "Off")
				.addOption("fromGoogle", "Google → Obsidian")
				.addOption("both", "Both ways")
				.setValue(this.s.subtaskLinkMode)
				.onChange(async (v) => {
					this.s.subtaskLinkMode = v as typeof this.s.subtaskLinkMode;
					await this.save();
				}));
		new Setting(el)
			.setName("Completing a parent that has open subtasks")
			.setDesc("Google completes a parent's subtasks along with it, and won't reopen a subtask while its parent is completed. Applies when you complete the parent in Obsidian.")
			.addDropdown((d) => d
				.addOption("google", "Complete its subtasks too (Google's default)")
				.addOption("unnest", "Move open subtasks to the top level first")
				.addOption("hold", "Keep it open in Google until its subtasks are done")
				.addOption("ask", "Ask me")
				.setValue(this.s.parentCompleteAction)
				.onChange(async (v) => {
					this.s.parentCompleteAction = v as typeof this.s.parentCompleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName("Deleting a parent that has subtasks")
			.setDesc("Google deletes a parent's subtasks along with it, and their notes would then go to Obsidian's trash. Applies when you delete the parent's note with Propagate deletions on.")
			.addDropdown((d) => d
				.addOption("google", "Delete its subtasks too (Google's default)")
				.addOption("unnest", "Move its subtasks to the top level first")
				.addOption("ask", "Ask me")
				.setValue(this.s.parentDeleteAction)
				.onChange(async (v) => {
					this.s.parentDeleteAction = v as typeof this.s.parentDeleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName("Moving a parent to another list")
			.setDesc("Google moves a parent's subtasks along with it, so their notes get the new list's context too. Applies when you change the parent's context in Obsidian.")
			.addDropdown((d) => d
				.addOption("google", "Its subtasks move with it (Google's default)")
				.addOption("unnest", "Its subtasks move to the top level and stay")
				.setValue(this.s.parentMoveAction)
				.onChange(async (v) => {
					this.s.parentMoveAction = v as typeof this.s.parentMoveAction;
					await this.save();
				}));
		new Setting(el)
			.setName("Pending subtask decisions")
			.setDesc('With "Ask me", a completion or deletion waits until you answer. The question shows once; reopen any you dismissed here or with the "Pending subtask decisions" command.')
			.addButton((b) => b.setButtonText("Show").onClick(() => this.plugin.openSubtaskDecisions()));
	}

	private taskNotesSection(el: HTMLElement) {
		new Setting(el).setName("TaskNotes").setHeading();
		const detected = !!getTaskNotesSettings(this.app);
		new Setting(el)
			.setName("Use TaskNotes settings")
			.setDesc(detected
				? "Read the tasks folder, task tag, property names and statuses from the TaskNotes plugin."
				: "TaskNotes is not loaded; the values below are used.")
			.addToggle((t) => t.setValue(this.s.useTaskNotesSettings).onChange(async (v) => {
				this.s.useTaskNotesSettings = v;
				await this.save();
				this.display();
			}));

		const cfg = resolveConfig(this.app, this.s);
		if (cfg.source === "tasknotes") {
			const idText = cfg.identification.kind === "tag" ? `tag #${cfg.identification.tag}` : `property ${cfg.identification.name}: ${cfg.identification.value}`;
			el.createEl("p", {
				cls: "setting-item-description",
				text: `In use: folder “${cfg.tasksFolder}”, tasks identified by ${idText}, open status “${cfg.defaultOpenStatus}”, completed statuses ${cfg.completedStatuses.map((s) => `“${s}”`).join(", ")}.`,
			});
			return;
		}

		const field = (key: keyof TaskNotesFallback, name: string, desc?: string) => {
			const st = new Setting(el).setName(name);
			if (desc) st.setDesc(desc);
			const value = this.s.fallback[key];
			if (typeof value === "boolean") {
				st.addToggle((t) => t.setValue(value).onChange(async (v) => {
					(this.s.fallback[key] as boolean) = v;
					await this.save();
				}));
			} else {
				st.addText((t) => t.setValue(value).onChange(async (v) => {
					(this.s.fallback[key] as string) = v.trim();
					await this.save();
				}));
			}
		};
		field("tasksFolder", "Tasks folder", "New task notes from Google are created here.");
		field("taskTag", "Task tag");
		field("storeTitleInFilename", "Title is the file name");
		field("filenameTemplate", "File name template", "Used for new notes when the title isn't the file name. {{title}}, {{date}}, {{year}}, {{month}}, {{day}} and other TaskNotes variables work.");
		field("titleField", "Title property");
		field("statusField", "Status property");
		field("dueField", "Due property");
		field("scheduledField", "Scheduled property");
		field("contextsField", "Contexts property");
		field("projectsField", "Projects property", "Where a subtask's parent task gets linked, so TaskNotes recognises it as a subtask.");
		field("priorityField", "Priority property");
		field("completedDateField", "Completed date property");
		field("dateCreatedField", "Date created property");
		field("dateModifiedField", "Date modified property");
		field("defaultStatus", "Default open status");
		field("doneStatus", "Done status");
		field("completedStatuses", "Completed statuses", "Comma-separated.");
		field("defaultPriority", "Default priority");
	}

	private advancedSection(el: HTMLElement) {
		new Setting(el).setName("Advanced").setHeading();
		new Setting(el)
			.setName("Google task ID property")
			.setDesc("Frontmatter key that links a note to its Google task. Changing it unlinks existing notes.")
			.addText((t) => t.setValue(this.s.idProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.idProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName("Google list ID property")
			.addText((t) => t.setValue(this.s.listIdProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.listIdProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName("Sync log")
			.setDesc(`What the last ${SYNC_LOG_LIMIT} syncs that changed something did: tasks created, updated, moved, deleted or unlinked on each side, and any errors. Also available as the "Show sync log" command.`)
			.addButton((b) => b.setButtonText("Show sync log").onClick(() => new SyncLogModal(this.app, this.s.syncLog).open()));
		new Setting(el)
			.setName("Google task links property")
			.setDesc("Frontmatter key for the task's links from Google (e.g. a Gmail message), written as a list — a task can have more than one. Informational only: never read back or sent to Google.")
			.addText((t) => t.setValue(this.s.linksProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.linksProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName("Reset sync state")
			.setDesc("Forget what was last synced. Links in note frontmatter are kept; the next sync treats every pair as changed on both sides and the newer side wins. This clears the deletion safety net, so a deletion it had blocked can go through on the next sync.")
			.addButton((b) => b.setButtonText("Reset").setWarning().onClick(async () => {
				this.s.records = {};
				this.s.ignoredRemoteIds = [];
				this.plugin.setLastSync(0);
				await this.save();
				new Notice("Sync state reset.");
				this.display();
			}));
	}
}
