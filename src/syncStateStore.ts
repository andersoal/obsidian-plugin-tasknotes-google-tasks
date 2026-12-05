import { normalizePath, Vault } from "obsidian";
import type { PendingSubtaskDecision, SyncLogEntry, SyncRecord } from "./sync/model";

/** Internal sync bookkeeping: what's linked, and what's been deliberately unlinked. */
export interface SyncState {
	/** Keyed by Google task ID. */
	records: Record<string, SyncRecord>;
	/** Google task IDs the user unlinked; never re-imported. */
	ignoredRemoteIds: string[];
	/** "Ask" questions about a parent's subtasks, keyed by the parent's Google task ID. */
	pendingSubtaskDecisions: Record<string, PendingSubtaskDecision>;
	/** Most recent first; only syncs that changed something or failed somewhere. */
	syncLog: SyncLogEntry[];
}

export const DEFAULT_SYNC_STATE: SyncState = { records: {}, ignoredRemoteIds: [], pendingSubtaskDecisions: {}, syncLog: [] };

const FILE_NAME = "sync-state.json";

/**
 * Reads and writes sync-state.json next to data.json (via the vault adapter, the
 * pattern Obsidian's own API docs use for a plugin file that isn't data.json). This
 * keeps the plugin's user-edited configuration separate from its own derived
 * bookkeeping, which grows with every linked task and is never hand-edited.
 */
export class SyncStateStore {
	constructor(private adapter: Vault["adapter"], private pluginDir: string) {}

	private get path(): string {
		return normalizePath(`${this.pluginDir}/${FILE_NAME}`);
	}

	async load(): Promise<SyncState> {
		try {
			return { ...DEFAULT_SYNC_STATE, ...JSON.parse(await this.adapter.read(this.path)) };
		} catch {
			return { records: {}, ignoredRemoteIds: [], pendingSubtaskDecisions: {}, syncLog: [] };
		}
	}

	async save(state: SyncState): Promise<void> {
		await this.adapter.write(this.path, JSON.stringify(state));
	}
}
