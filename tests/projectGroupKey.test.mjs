// Regression test for review item 5: lists/reports must not merge different projects that share a name.
// Run: node --test tests/projectGroupKey.test.mjs   (Node 22.18+/24 strips the TypeScript types of src/lib/projects.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectGroupKey } from "../src/lib/projects.ts";

const group = (rows) => {
  const m = new Map();
  for (const r of rows) m.set(projectGroupKey(r), [...(m.get(projectGroupKey(r)) ?? []), r]);
  return m;
};

test("two linked projects with the same customer and name stay separate", () => {
  const rows = [
    { customer_name: "ลูกค้า ก", project_name: "ราชวิถี ชั้น 5", project_id: "p-1" },
    { customer_name: "ลูกค้า ก", project_name: "ราชวิถี ชั้น 5", project_id: "p-2" },
    { customer_name: "ลูกค้า ก", project_name: "ราชวิถี ชั้น 5", project_id: "p-1" },
  ];
  const g = group(rows);
  assert.equal(g.size, 2);
  assert.equal(g.get("pid:p-1").length, 2);
});

test("a linked project never merges with legacy name-only rows of the same name", () => {
  const g = group([
    { customer_name: "ลูกค้า ก", project_name: "ราชวิถี ชั้น 5", project_id: "p-1" },
    { customer_name: "ลูกค้า ก", project_name: "ราชวิถี ชั้น 5", project_id: null },
  ]);
  assert.equal(g.size, 2);
});

test("legacy rows keep the old customer + project-name grouping", () => {
  const g = group([
    { customer_name: "ลูกค้า ก", project_name: "ชั้น 5" },
    { customer_name: "ลูกค้า ก", project_name: "ชั้น 5", project_id: null },
    { customer_name: "ลูกค้า ก", project_name: null },
    { customer_name: "ลูกค้า ข", project_name: "ชั้น 5" },
  ]);
  assert.deepEqual([...g.keys()], ["name:ลูกค้า ก|ชั้น 5", "name:ลูกค้า ก|", "name:ลูกค้า ข|ชั้น 5"]);
  assert.equal(g.get("name:ลูกค้า ก|ชั้น 5").length, 2);
});

test("a project name containing the separator can't collide with a linked key", () => {
  assert.notEqual(projectGroupKey({ customer_name: "pid:x", project_name: "" }), projectGroupKey({ project_id: "x" }));
});
