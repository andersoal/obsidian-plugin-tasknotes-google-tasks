import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_LISTS_PER_SYNC, planListCreations } from "../src/sync/lists";
import type { ListMapping } from "../src/settings";

const map = (listTitle: string, context = "", enabled = true): ListMapping => ({ listId: "id-" + listTitle, listTitle, context, enabled, present: true });

test("a planned list can have another title than its context", () => {
	const plan = planListCreations([{ context: "work", title: "Trabalho" }], [], [], 3);
	assert.deepEqual(plan.create, [{ context: "work", title: "Trabalho" }]);
});

test("a blank title uses the context name, and a leading @ is dropped", () => {
	assert.deepEqual(planListCreations([{ context: "@home", title: "  " }], [], [], 3).create, [{ context: "home", title: "home" }]);
});

test("a context that already maps to a list needs no new list", () => {
	const plan = planListCreations([{ context: "work", title: "Trabalho" }], ["work"], [map("Work", "work")], 3);
	assert.deepEqual(plan.create, []);
	assert.deepEqual(plan.waiting, []);
});

test("a title that already exists in Google is never created again, and the log says why", () => {
	const plan = planListCreations([{ context: "work", title: "trabalho" }], [], [map("Trabalho")], 3);
	assert.deepEqual(plan.create, []);
	assert.equal(plan.notes.length, 1);
	assert.match(plan.notes[0], /already exists/);
});

test("contexts on notes get a list named like the context, after the planned lists", () => {
	const plan = planListCreations([{ context: "a", title: "A list" }], ["zeta", "beta", "a"], [], 5);
	assert.deepEqual(plan.create.map((p) => p.title), ["A list", "beta", "zeta"]);
});

test("a used context whose name matches an unmapped Google list does not create a duplicate", () => {
	const plan = planListCreations([], ["errands"], [map("Errands")], 3);
	assert.deepEqual(plan.create, []);
});

test("at most the limit is created, and planned lists past it wait for the next run", () => {
	const planned = ["a", "b", "c", "d", "e"].map((context) => ({ context, title: "" }));
	const plan = planListCreations(planned, ["x", "y"], [], MAX_LISTS_PER_SYNC);
	assert.deepEqual(plan.create.map((p) => p.context), ["a", "b", "c"]);
	assert.deepEqual(plan.waiting.map((p) => p.context), ["d", "e"], "used contexts are recomputed each run, so they do not wait");
});

test("a context planned twice is created once", () => {
	const plan = planListCreations([{ context: "w", title: "One" }, { context: "@w", title: "Two" }], [], [], 3);
	assert.deepEqual(plan.create, [{ context: "w", title: "One" }]);
});

test("the explicit command has no limit", () => {
	const planned = ["a", "b", "c", "d", "e"].map((context) => ({ context, title: "" }));
	assert.equal(planListCreations(planned, [], [], Infinity).create.length, 5);
});
