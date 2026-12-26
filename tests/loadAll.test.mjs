import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/alias-hooks.mjs", import.meta.url);
const { loadAllPages, loadByIds } = await import("../src/lib/loadAll.ts");

const list = (n) => Array.from({ length: n }, (_, i) => ({ id: `id${i}` }));
// a server that never returns more than `max` rows per request, whatever is asked
const server = (rows, max) => async (from, to) => ({ data: rows.slice(from, Math.min(to + 1, from + max)), error: null, count: rows.length });

test("loadAllPages: everything, around and above the 1,000-row limit", async () => {
  for (const n of [0, 1, 999, 1000, 1001, 2500]) assert.equal((await loadAllPages(server(list(n), 1000))).length, n);
  assert.equal((await loadAllPages(server(list(2500), 300))).length, 2500); // server limit lower than the page size
});
test("loadAllPages: error, missing count, short list and a list that changed between pages all throw", async () => {
  await assert.rejects(loadAllPages(async () => ({ data: null, error: { message: "x" }, count: null })));
  await assert.rejects(loadAllPages(async () => ({ data: list(3), error: null, count: null })));
  await assert.rejects(loadAllPages(async (from) => ({ data: from ? [] : list(3), error: null, count: 5 })), /ไม่ครบ/);
  await assert.rejects(loadAllPages(async (from) => ({ data: from ? [{ id: "id2" }] : list(3), error: null, count: 4 })), /ไม่ครบ/);
});
test("loadByIds: batches, no repeats, null is an answer, a missing one throws", async () => {
  const sizes = [];
  const ids = list(1201).map((r) => r.id);
  const got = await loadByIds([...ids, "id0"], async (part) => { sizes.push(part.length); return part.map((id) => [id, id === "id7" ? null : 1]); });
  assert.deepEqual(sizes, [500, 500, 201]);
  assert.equal(got.size, 1201);
  assert.equal(got.get("id7"), null);
  assert.equal((await loadByIds([], async () => assert.fail("no request for no ids"))).size, 0);
  await assert.rejects(loadByIds(ids, async (part) => part.slice(0, 300).map((id) => [id, 1])), /ไม่ครบ/);
});
