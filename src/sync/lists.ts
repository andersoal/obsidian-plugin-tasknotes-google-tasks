import type { GoogleTaskList } from "../google/tasksApi";
import type { ListMapping, PlannedList } from "../settings";
import { normaliseContext } from "./model";

/**
 * Merge the Google Tasks lists returned by the API into the stored mappings.
 * New lists are added disabled with no context; missing lists are flagged.
 */
export function mergeLists(existing: ListMapping[], lists: GoogleTaskList[]): ListMapping[] {
	const byId = new Map(existing.map((m) => [m.listId, m]));
	const seen = new Set<string>();
	const out: ListMapping[] = [];
	for (const l of lists) {
		seen.add(l.id);
		const prev = byId.get(l.id);
		out.push(prev
			? { ...prev, listTitle: l.title, present: true }
			: { listId: l.id, listTitle: l.title, context: "", enabled: false, present: true });
	}
	for (const m of existing) if (!seen.has(m.listId)) out.push({ ...m, present: false });
	return out;
}

/** Active mappings: enabled, present, with a context. Throws if two lists share a context. */
export function activeMappings(mappings: ListMapping[]): ListMapping[] {
	const active = mappings.filter((m) => m.enabled && m.present && m.context.trim());
	const seen = new Map<string, string>();
	for (const m of active) {
		const ctx = normaliseContext(m.context);
		const other = seen.get(ctx);
		if (other) throw new Error(`Context "${ctx}" is mapped to both "${other}" and "${m.listTitle}". Each context must map to one list.`);
		seen.set(ctx, m.listTitle);
	}
	return active;
}

/** A sync creates at most this many lists on its own. A typo in a context then cannot create a flood of lists. */
export const MAX_LISTS_PER_SYNC = 3;

export interface ListPlan {
	/** Lists to create now, planned ones first. */
	create: PlannedList[];
	/** Planned lists that wait for a later run (over the limit). Lists to skip are not here. */
	waiting: PlannedList[];
	/** Why a list was skipped, for the log. */
	notes: string[];
}

/**
 * Decide which Google lists to create.
 * - A planned list whose context already maps to a list is done, and drops out.
 * - A list whose title already exists in Google is never created again. The user maps the existing list instead.
 * - `usedContexts` (contexts on notes) get a list titled like the context, after the planned lists.
 * - At most `limit` lists are created. The planned ones past the limit wait.
 */
export function planListCreations(planned: PlannedList[], usedContexts: string[], mappings: ListMapping[], limit: number): ListPlan {
	const key = (s: string) => s.trim().toLowerCase();
	const mapped = new Set(mappings.filter((m) => m.enabled && m.present && m.context.trim()).map((m) => normaliseContext(m.context)));
	const titles = new Set(mappings.filter((m) => m.present).map((m) => key(m.listTitle)));
	const notes: string[] = [];
	const seen = new Set<string>();
	const candidates: { item: PlannedList; planned: boolean }[] = [];
	const consider = (context: string, title: string, isPlanned: boolean) => {
		const ctx = normaliseContext(context);
		if (!ctx || seen.has(ctx)) return;
		seen.add(ctx);
		if (mapped.has(ctx)) return;
		const t = title.trim() || ctx;
		if (titles.has(key(t))) {
			notes.push(`A Google list titled "${t}" already exists, so none was created for the context "${ctx}". Map that list to it in the settings.`);
			return;
		}
		candidates.push({ item: { context: ctx, title: t }, planned: isPlanned });
	};
	for (const p of planned) consider(p.context, p.title, true);
	for (const c of [...usedContexts].sort()) consider(c, "", false);
	const create = candidates.slice(0, limit).map((c) => c.item);
	const waiting = candidates.slice(limit).filter((c) => c.planned).map((c) => c.item);
	if (candidates.length > limit) notes.push(`${candidates.length - limit} more list(s) wait for the next run (limit ${limit}).`);
	return { create, waiting, notes };
}
