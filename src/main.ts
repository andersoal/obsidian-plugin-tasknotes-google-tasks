import { Notice, Platform, Plugin, TAbstractFile, TFile } from "obsidian";
import { refresh, revoke, signIn } from "./google/auth";
import { TasksApi } from "./google/tasksApi";
import { createSecretsStore, DEFAULT_SECRETS, Secrets, SecretsBackend, SecretsStore } from "./secretsStore";
import { DEFAULT_SETTINGS, PluginSettings } from "./settings";
import { SettingsTab } from "./settingsTab";
import { SyncEngine, SyncSummary } from "./sync/engine";
import { resolveConfig } from "./tasknotes/config";
import { TaskNoteRepository } from "./tasknotes/repository";
import { errorMessage } from "./util";

const INDEX_WAIT_MS = 10_000;
/** Quiet period after the last local change before a change-triggered sync. */
const CHANGE_DEBOUNCE_MS = 3_000;
/** How long to ignore change events for files the sync itself just wrote. */
const OWN_WRITE_GRACE_MS = 5_000;
/** Local-storage key for this device's last sync time. Kept out of data.json so a sync doesn't rewrite the synced settings file. */
const LAST_SYNC_KEY = "tasknotes-google-tasks:lastSync";

export default class TaskNotesGoogleTasksPlugin extends Plugin {
	settings!: PluginSettings;
	secrets: Secrets = DEFAULT_SECRETS;
	private secretsStore!: SecretsStore;
	api!: TasksApi;
	private syncing = false;
	private intervalId: number | null = null;
	private statusBar!: HTMLElement;
	private changeTimer: number | null = null;
	/** A change arrived during a sync; run again when it finishes. */
	private resyncPending = false;
	/** Path → time until which change events for it are our own writes. */
	private ownWrites = new Map<string, number>();
	private runningEngine: SyncEngine | null = null;
	/** When this device last finished a sync (ms), or 0. Per device, never in data.json. */
	lastSync = 0;
	/** data.json as last loaded or saved, so a sync that changed nothing doesn't rewrite it. */
	private savedJson = "";
	/** This computer's hostname, or null on mobile. */
	readonly hostname: string | null = readHostname();

	async onload() {
		await this.loadSettings();
		this.api = new TasksApi(() => this.getAccessToken());

		this.statusBar = this.addStatusBarItem();
		this.updateStatusBar();

		this.addRibbonIcon("refresh-cw", "Sync with Google Tasks", () => void this.sync(true));
		this.addCommand({ id: "sync", name: "Sync with Google Tasks", callback: () => void this.sync(true) });
		this.addCommand({ id: "refresh-lists", name: "Refresh Google Tasks lists", callback: () => void this.refreshLists() });
		this.addCommand({ id: "sign-in", name: "Sign in to Google", callback: () => void this.signIn() });
		this.addCommand({ id: "sync-only-here", name: "Sync automatically only on this computer", callback: () => {
			if (this.hostname) void this.setSyncHost(this.hostname);
			else new Notice("Google Tasks: only a desktop computer can be the one that syncs.");
		} });
		this.addCommand({ id: "sync-anywhere", name: "Sync automatically on every device", callback: () => void this.setSyncHost("") });
		this.addCommand({ id: "toggle-status-bar", name: "Toggle status bar sync time", callback: () => void this.setStatusBarVisible(!this.settings.showStatusBar) });

		this.addSettingTab(new SettingsTab(this.app, this));

		this.registerEvent(this.app.metadataCache.on("changed", (file) => this.onTaskChanged(file)));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onTaskChanged(file, oldPath)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.onTaskChanged(file)));

		this.app.workspace.onLayoutReady(async () => {
			this.restartInterval();
			if (this.syncHere && this.settings.syncOnStartup && this.secrets.tokens) {
				await this.waitForIndex();
				void this.sync(false);
			}
		});
	}

	onunload() {
		this.clearInterval();
		if (this.changeTimer !== null) window.clearTimeout(this.changeTimer);
	}

	/** Queue a sync after a task note is created, edited, renamed or deleted. */
	private onTaskChanged(file: TAbstractFile, oldPath?: string) {
		if (!this.syncHere || !this.settings.syncOnChange || !this.secrets.tokens) return;
		if (!(file instanceof TFile) || file.extension !== "md") return;
		const now = Date.now();
		if ((this.ownWrites.get(file.path) ?? 0) > now || (oldPath && (this.ownWrites.get(oldPath) ?? 0) > now)) return;
		if (!this.isSyncedTask(file, oldPath)) return;
		if (this.syncing) {
			const touched = this.runningEngine?.touchedPaths;
			if (touched?.has(file.path) || (oldPath && touched?.has(oldPath))) return;
			this.resyncPending = true;
			return;
		}
		this.scheduleChangeSync();
	}

	/** A note we should react to: a task note now, or a note that was linked before (deleted or untagged). */
	private isSyncedTask(file: TFile, oldPath?: string): boolean {
		const known = Object.values(this.settings.records).some((r) => r.path === file.path || r.path === oldPath);
		if (known) return true;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const cfg = resolveConfig(this.app, this.settings);
		return new TaskNoteRepository(this.app, cfg, this.settings.idProperty, this.settings.listIdProperty).isTaskFrontmatter(fm);
	}

	private scheduleChangeSync() {
		if (this.changeTimer !== null) window.clearTimeout(this.changeTimer);
		this.changeTimer = window.setTimeout(() => {
			this.changeTimer = null;
			void this.sync(false);
		}, CHANGE_DEBOUNCE_MS);
	}

	async loadSettings() {
		const data = (await this.loadData()) ?? {};
		this.savedJson = JSON.stringify(data);
		// Older versions kept lastSync, and the OAuth client secret and tokens, in data.json.
		const { lastSync: legacyLastSync, clientId: legacyClientId, clientSecret: legacyClientSecret, tokens: legacyTokens, ...rest } = data;
		this.settings = { ...DEFAULT_SETTINGS, ...rest, fallback: { ...DEFAULT_SETTINGS.fallback, ...(rest.fallback ?? {}) } };
		this.secretsStore = createSecretsStore(this.settings.secretsBackend, this.app, this.pluginDir());
		this.secrets = await this.secretsStore.load();
		if (!this.secrets.clientId && !this.secrets.clientSecret && !this.secrets.tokens && (legacyClientId || legacyClientSecret || legacyTokens)) {
			this.secrets = { clientId: legacyClientId ?? "", clientSecret: legacyClientSecret ?? "", tokens: legacyTokens ?? null };
			await this.saveSecrets();
			await this.saveSettings(); // rewrites data.json without the now-migrated secret fields
		}
		const stored = Number(this.loadLocal(LAST_SYNC_KEY));
		this.lastSync = stored > 0 ? stored : 0;
		if (!this.lastSync && this.syncHere && Number(legacyLastSync) > 0) this.setLastSync(Number(legacyLastSync));
	}

	/** Record this device's last sync time in local storage. */
	setLastSync(time: number) {
		this.lastSync = time;
		this.saveLocal(LAST_SYNC_KEY, time || null);
	}

	/** Vault-scoped localStorage; `App.loadLocalStorage` needs Obsidian 1.8.7, so fall back for older versions. */
	private loadLocal(key: string): unknown {
		const app = this.app as { loadLocalStorage?: (k: string) => unknown; appId?: string };
		if (typeof app.loadLocalStorage === "function") return app.loadLocalStorage(key);
		try { return JSON.parse(window.localStorage.getItem(`${app.appId ?? ""}-${key}`) ?? "null"); } catch { return null; }
	}

	private saveLocal(key: string, value: unknown) {
		const app = this.app as { saveLocalStorage?: (k: string, v: unknown) => void; appId?: string };
		if (typeof app.saveLocalStorage === "function") return app.saveLocalStorage(key, value);
		const k = `${app.appId ?? ""}-${key}`;
		if (value === null) window.localStorage.removeItem(k);
		else window.localStorage.setItem(k, JSON.stringify(value));
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.savedJson = JSON.stringify(this.settings);
	}

	async saveSecrets() {
		await this.secretsStore.save(this.secrets);
	}

	private pluginDir(): string {
		return this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
	}

	/** Move secrets to the other backend (file ↔ OS Secret Storage) and clear the old one. */
	async setSecretsBackend(backend: SecretsBackend) {
		if (backend === this.settings.secretsBackend) return;
		const oldStore = this.secretsStore;
		const newStore = createSecretsStore(backend, this.app, this.pluginDir());
		await newStore.save(this.secrets);
		await oldStore.clear();
		this.secretsStore = newStore;
		this.settings.secretsBackend = backend;
		await this.saveSettings();
	}

	/** Save only if settings differ from what's in data.json. Every write wakes every device syncing the vault. */
	async saveSettingsIfChanged() {
		if (JSON.stringify(this.settings) !== this.savedJson) await this.saveSettings();
	}

	/** Restart the periodic sync timer from current settings. */
	restartInterval() {
		this.clearInterval();
		if (!this.syncHere || !this.settings.autoSync) return;
		const minutes = Math.max(1, Number(this.settings.syncIntervalMinutes) || DEFAULT_SETTINGS.syncIntervalMinutes);
		this.intervalId = window.setInterval(() => void this.sync(false), minutes * 60_000);
		this.registerInterval(this.intervalId);
	}

	private clearInterval() {
		if (this.intervalId !== null) window.clearInterval(this.intervalId);
		this.intervalId = null;
	}

	/** Wait (bounded) for the metadata cache to finish indexing so no task note looks missing. */
	private waitForIndex(): Promise<void> {
		return new Promise((resolve) => {
			const timer = window.setTimeout(done, INDEX_WAIT_MS);
			const ref = this.app.metadataCache.on("resolved", done);
			const self = this;
			function done() {
				window.clearTimeout(timer);
				self.app.metadataCache.offref(ref);
				resolve();
			}
		});
	}

	async getAccessToken(): Promise<string> {
		const t = this.secrets.tokens;
		if (!t) throw new Error("Not signed in to Google.");
		if (Date.now() < t.expiresAt) return t.accessToken;
		this.secrets.tokens = await refresh(this.client(), t);
		await this.saveSecrets();
		return this.secrets.tokens.accessToken;
	}

	private client() {
		return { clientId: this.secrets.clientId.trim(), clientSecret: this.secrets.clientSecret.trim() };
	}

	async signIn() {
		try {
			new Notice("Opening Google sign-in in your browser…");
			this.secrets.tokens = await signIn(this.client());
			await this.saveSecrets();
			new Notice("Signed in to Google Tasks.");
			await this.refreshLists();
		} catch (e) {
			new Notice(`Google sign-in failed: ${errorMessage(e)}`, 10_000);
		}
	}

	async signOut() {
		if (this.secrets.tokens) await revoke(this.secrets.tokens).catch(() => {});
		this.secrets.tokens = null;
		await this.saveSecrets();
	}

	async refreshLists() {
		try {
			await new SyncEngine(this.app, this.api, this.settings).refreshLists();
			await this.saveSettings();
			new Notice(`Found ${this.settings.listMappings.filter((m) => m.present).length} Google Tasks lists.`);
		} catch (e) {
			new Notice(`Could not load Google Tasks lists: ${errorMessage(e)}`, 10_000);
		}
	}

	/** Whether automatic syncs run here: no computer is chosen, or this is the chosen one. */
	get syncHere(): boolean {
		const host = this.settings.syncHost.trim();
		return !host || host === this.hostname;
	}

	/** Choose the one computer that syncs automatically; "" means every device. */
	async setSyncHost(host: string, quiet = false) {
		this.settings.syncHost = host;
		await this.saveSettings();
		this.restartInterval();
		if (!this.syncHere && this.changeTimer !== null) {
			window.clearTimeout(this.changeTimer);
			this.changeTimer = null;
		}
		this.updateStatusBar();
		if (!quiet) new Notice(host ? `Google Tasks: only ${host} syncs automatically now.` : "Google Tasks: every device syncs automatically now.");
	}

	/** `interactive` syncs (command, ribbon, button) run even when automatic sync is paused on this device. */
	async sync(interactive: boolean): Promise<SyncSummary | null> {
		if (!interactive && !this.syncHere) return null;
		if (this.syncing) {
			if (interactive) new Notice("A Google Tasks sync is already running.");
			return null;
		}
		if (!this.secrets.tokens) {
			if (interactive) new Notice("Sign in to Google in the TaskNotes Google Tasks settings first.");
			return null;
		}
		this.syncing = true;
		this.resyncPending = false;
		this.updateStatusBar("syncing…");
		const engine = new SyncEngine(this.app, this.api, this.settings, (m) => console.debug(`[tasknotes-google-tasks] ${m}`));
		this.runningEngine = engine;
		try {
			const s = await engine.run();
			this.setLastSync(Date.now());
			await this.saveSettingsIfChanged();
			const changed = s.pushed + s.pulled + s.createdLocal + s.createdRemote + s.deletedLocal + s.deletedRemote;
			if (s.errors.length) {
				new Notice(`Google Tasks sync finished with ${s.errors.length} error(s). See the developer console.`, 10_000);
				console.warn("[tasknotes-google-tasks] sync errors", s.errors);
			} else if (interactive || changed) {
				new Notice(describe(s));
			}
			return s;
		} catch (e) {
			// Log text, not the Error object: log collectors such as Logstravaganza serialize an Error as "{}".
			console.error(`[tasknotes-google-tasks] sync failed: ${errorMessage(e)}${e instanceof Error && e.stack ? `\n${e.stack}` : ""}`);
			new Notice(`Google Tasks sync failed: ${errorMessage(e)}`, 10_000);
			return null;
		} finally {
			this.syncing = false;
			this.runningEngine = null;
			const until = Date.now() + OWN_WRITE_GRACE_MS;
			for (const [path, t] of this.ownWrites) if (t <= Date.now()) this.ownWrites.delete(path);
			for (const path of engine.touchedPaths) this.ownWrites.set(path, until);
			this.updateStatusBar();
			if (this.resyncPending) {
				this.resyncPending = false;
				this.scheduleChangeSync();
			}
		}
	}

	async setStatusBarVisible(visible: boolean) {
		this.settings.showStatusBar = visible;
		await this.saveSettings();
		this.updateStatusBar();
	}

	/** Shown only on a device that syncs automatically; the sync time is this device's own. */
	private updateStatusBar(text?: string) {
		this.statusBar.toggle(this.settings.showStatusBar && this.syncHere);
		const last = this.lastSync ? new Date(this.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "never";
		this.statusBar.setText(`Google Tasks: ${text ?? last}`);
	}
}

function describe(s: SyncSummary): string {
	const parts: string[] = [];
	if (s.createdLocal) parts.push(`${s.createdLocal} imported`);
	if (s.createdRemote) parts.push(`${s.createdRemote} exported`);
	if (s.pulled) parts.push(`${s.pulled} updated from Google`);
	if (s.pushed) parts.push(`${s.pushed} updated in Google`);
	if (s.deletedLocal) parts.push(`${s.deletedLocal} removed locally`);
	if (s.deletedRemote) parts.push(`${s.deletedRemote} removed from Google`);
	return `Google Tasks sync: ${parts.length ? parts.join(", ") : "everything up to date"}.`;
}

function readHostname(): string | null {
	if (!Platform.isDesktopApp) return null;
	try {
		const os = (window as unknown as { require: (m: string) => { hostname(): string } }).require("os");
		return os.hostname() || null;
	} catch {
		return null;
	}
}
