/** What the status bar shows. No Obsidian imports, so tests can run it. */
import type { SyncSummary } from "./sync/engine";

/**
 * "text": the time of the last sync, as before.
 * "compact": a task icon and the letter G, and a number when something needs attention.
 * "icon": a small icon alone, and a number when something needs attention.
 */
export type StatusStyle = "text" | "compact" | "icon";

export type StatusKind = "syncing" | "sign-in-ended" | "signed-out" | "error" | "paused" | "idle";

export interface StatusInput {
	now: number;
	signedIn: boolean;
	signInEnded: boolean;
	syncing: boolean;
	autoSync: boolean;
	/** Epoch ms of this device's last sync, 0 for never. */
	lastSync: number;
	/** Epoch ms of the next automatic sync, 0 if none is scheduled. */
	nextAutoSync: number;
	lastRun: SyncSummary | null;
	/** Why the last sync failed outright (for example no network), or null. */
	lastFailure: string | null;
	pendingDecisions: number;
	/** Text to show while syncing, if the caller has one. */
	busyText?: string;
}

export interface StatusView {
	kind: StatusKind;
	/** A Lucide icon name that Obsidian ships. */
	icon: string;
	tone: "normal" | "muted" | "warn" | "error";
	spin: boolean;
	/** The visible text. Empty for the icon style when nothing needs attention. */
	text: string;
	/** Things that need attention: errors from the last sync, and pending decisions. */
	attention: number;
	/** Several lines, for the tooltip and for the top of the menu on mobile. */
	lines: string[];
}

export const defaultClock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function minutesLabel(ms: number): string {
	const min = Math.round(ms / 60_000);
	if (min < 1) return "less than a minute";
	if (min < 60) return plural(min, "minute");
	const h = Math.round(min / 60);
	return plural(h, "hour");
}

/** One line for what a sync changed, or "" if it changed nothing. */
export function changesLine(s: SyncSummary): string {
	const parts: string[] = [];
	if (s.createdLocal) parts.push(`${s.createdLocal} imported`);
	if (s.createdRemote) parts.push(`${s.createdRemote} exported`);
	if (s.pulled) parts.push(`${s.pulled} updated from Google`);
	if (s.pushed) parts.push(`${s.pushed} updated in Google`);
	if (s.deletedLocal) parts.push(`${s.deletedLocal} removed locally`);
	if (s.deletedRemote) parts.push(`${s.deletedRemote} removed from Google`);
	if (s.completedRemote) parts.push(`${s.completedRemote} completed in Google (note deleted)`);
	return parts.join(", ");
}

export function describeSummary(s: SyncSummary): string {
	return `Google Tasks sync: ${changesLine(s) || "everything up to date"}.`;
}

export function statusView(i: StatusInput, style: StatusStyle = "text", clock: (t: number) => string = defaultClock): StatusView {
	const errors = i.lastRun?.errors.length ?? 0;
	const attention = errors + i.pendingDecisions;
	const kind: StatusKind = i.syncing ? "syncing"
		: i.signInEnded ? "sign-in-ended"
		: !i.signedIn ? "signed-out"
		: i.lastFailure || errors ? "error"
		: !i.autoSync ? "paused"
		: "idle";

	const look: Record<StatusKind, Pick<StatusView, "icon" | "tone" | "spin">> = {
		syncing: { icon: "refresh-cw", tone: "normal", spin: true },
		"sign-in-ended": { icon: "alert-triangle", tone: "error", spin: false },
		"signed-out": { icon: "log-in", tone: "warn", spin: false },
		error: { icon: "alert-triangle", tone: "warn", spin: false },
		paused: { icon: "pause", tone: "muted", spin: false },
		// The compact style shows a task icon when idle, so the letter G next to it reads as "Google Tasks".
		idle: { icon: style === "compact" ? "check-square" : "refresh-cw", tone: i.pendingDecisions ? "warn" : "normal", spin: false },
	};

	const base = kind === "syncing" ? i.busyText ?? "syncing…"
		: kind === "sign-in-ended" ? "sign in needed"
		: kind === "signed-out" ? "not signed in"
		: i.lastSync ? clock(i.lastSync) : "never";
	const suffix = [
		errors ? plural(errors, "error") : "",
		i.pendingDecisions ? `${i.pendingDecisions} to decide` : "",
		kind === "paused" ? "paused" : "",
	].filter(Boolean);
	const text = style === "text" ? `Google Tasks: ${[base, ...suffix].join(" · ")}`
		: style === "compact" ? (attention ? `G ${attention}` : "G")
		: attention ? String(attention) : "";

	const lines: string[] = [];
	lines.push({
		syncing: "Syncing now.",
		"sign-in-ended": "Google ended your sign-in. Sign in again to resume syncing.",
		"signed-out": "Not signed in to Google.",
		error: i.lastFailure ? `The last sync failed: ${i.lastFailure}` : `${plural(errors, "error")} in the last sync. Open the sync log.`,
		paused: "Automatic sync is paused.",
		idle: i.lastSync ? "Up to date." : "Not synced yet.",
	}[kind]);
	if (i.lastSync) lines.push(`Last sync ${clock(i.lastSync)} (${minutesLabel(i.now - i.lastSync)} ago).`);
	const changed = i.lastRun ? changesLine(i.lastRun) : "";
	if (changed) lines.push(`It changed: ${changed}.`);
	if (kind === "idle" || kind === "error") {
		if (i.autoSync && i.nextAutoSync) lines.push(i.nextAutoSync > i.now ? `Next automatic sync in ${minutesLabel(i.nextAutoSync - i.now)}.` : "Next automatic sync is due.");
	}
	if (i.pendingDecisions) lines.push(`${plural(i.pendingDecisions, "subtask decision")} waiting.`);
	return { kind, ...look[kind], text, attention, lines };
}
