// Unit tests: cost preview and matching hints (src/lib/costing.ts). Money rules are also cross-checked against the
// database in supabase/tests/cost_mapping/run.mjs.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

register("./helpers/alias-hooks.mjs", import.meta.url);
const { codesLookAlike, manualNet, splitAmount, suggestLineMatches, supplierNet } = await import("../src/lib/costing.ts");

test("splitAmount: parts always add up; a missing weight gives no split", () => {
  const parts = splitAmount(100n, ["a", "b", "c"].map((line_id) => ({ line_id, weight: 1n })));
  assert.equal([...parts.values()].reduce((s, v) => s + v, 0n), 100n);
  assert.equal(splitAmount(100n, [{ line_id: "a", weight: 0n }]), null);
});

test("amounts before VAT; anything not a valid number gives null, never a guess", () => {
  assert.equal(manualNet("3", "7490", "included", "7"), 2100000n);
  assert.equal(manualNet("3", "7490", "excluded", ""), 2247000n);
  assert.equal(manualNet("3", "7490", "", "7"), null);
  assert.equal(manualNet("", "1", "none", ""), null);
  assert.equal(supplierNet(1160, "4", 4, "33.5", "USD"), 3886000n);
  assert.equal(supplierNet(1160, "5", 4, "33.5", "USD"), null);
  assert.equal(supplierNet(1160, "4", 4, "", "USD"), null);
});

test("codes: a hint only when one starts with the other; SP4.4 and SF4.4 are not alike", () => {
  assert.ok(codesLookAlike("SF4.3", "SF4.3-3FL"));
  assert.ok(!codesLookAlike("SP4.4", "SF4.4-3FL"));
  assert.ok(!codesLookAlike("", "SF4.4") && !codesLookAlike(null, null));
});

test("next revision: suggests only unambiguous pairs, each old line once", () => {
  const base = [
    { line_id: "1", item_code: "A", description: "ตู้" },
    { line_id: "2", item_code: "B", description: "โต๊ะ" },
    { line_id: "3", item_code: null, description: "ขนส่ง" },
    { line_id: "4", item_code: null, description: "ซ้ำ" },
    { line_id: "5", item_code: null, description: "ซ้ำ" },
  ];
  const got = suggestLineMatches(
    [{ item_code: "b", description: "โต๊ะ ใหม่" }, { item_code: "A", description: "ตู้" }, { item_code: "", description: "ขนส่ง" }, { item_code: "", description: "ซ้ำ" }, { item_code: "Z", description: "อื่น" }],
    base
  );
  assert.deepEqual(got, ["2", "1", "3", "", ""]);
});
