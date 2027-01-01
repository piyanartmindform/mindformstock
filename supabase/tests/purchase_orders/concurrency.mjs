// Concurrency tests for Phase 3B-1 (purchase orders), on the LOCAL Supabase stack (real Postgres, two admin sessions at once).
//
//   PG_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres node concurrency.mjs
//
// Needs the `pg` package (not a repo dependency): copy this file to a temporary folder where `npm i pg` was done.
// Refuses any non-local host. Works in its own projects, which stay (purchase history can't be deleted). Reset with setup-local-db.mjs.
import pg from "pg";

const url = process.env.PG_URL ?? "";
if (!url || !["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) {
  console.error("PG_URL must be set and local");
  process.exit(2);
}
const ADMIN = "e2e00000-0000-4000-8000-00000000000a";
const CUSTOMER = "e2e20000-0000-4000-8000-000000000001";
const results = [];
const record = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });
async function connect(uid) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  if (uid) {
    await c.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
    await c.query("set role authenticated");
  }
  return c;
}
const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
const outcome = (p) => p.then((value) => ({ ok: true, value }), (e) => ({ ok: false, msg: e.message }));
// A acts in an open transaction, B starts; then A commits. Says whether B had to wait, and what came out of it
async function race(name, waits, a, b) {
  await A.query("begin");
  const ra = await outcome(a());
  if (!ra.ok) { await A.query("rollback"); record(`${name}: A`, false, ra.msg); return { ok: false, msg: "" }; }
  const pb = outcome(b());
  const state = await Promise.race([pb.then(() => "done"), new Promise((r) => setTimeout(() => r("blocked"), 600))]);
  record(`${name}: B ${waits ? "waits for A" : "doesn't wait"}`, state === (waits ? "blocked" : "done"), state);
  await A.query("commit");
  return pb;
}
const sup = await connect(null);
const A = await connect(ADMIN);
const B = await connect(ADMIN);
const rpc = (c, fn, ...a) => one(c, `select ${fn}(${a.map((x, i) => `$${i + 1}${x !== null && typeof x === "object" ? "::jsonb" : ""}`).join(", ")}) r`, a.map((x) => (x !== null && typeof x === "object" ? JSON.stringify(x) : x))).then((r) => r.r);
const id = () => crypto.randomUUID();
const newProject = async (name) => (await one(sup, "insert into projects_mf (customer_id, name) values ($1, $2) returning id", [CUSTOMER, name])).id;
const line = (cost, n) => ({ cost_id: cost, quantity: String(n), plan_quantity: String(n), unit_price: "100", unit: "ใบ", description: "ตู้" });
const outside = [{ description: "ของ", quantity: "1", unit_price: "100", outside_reason: "x" }];
const save = (c, p, h, l) => rpc(c, "save_purchase_order", p, null, null, h, l, id());
const issue = (c, d, req = id()) => rpc(c, "issue_purchase_order", d.id, d.version, "x", req);
const rev = async (c, p) => (await rpc(c, "get_project_costing", p)).cost_revision;
const deadlock = /deadlock/i;
try {
  const p1 = await newProject("ทดสอบซื้อพร้อมกัน 1"), p2 = await newProject("ทดสอบซื้อพร้อมกัน 2");
  const S = (await rpc(A, "save_supplier", null, null, { name: `Supplier ${id().slice(0, 8)}` }, id())).id;
  const sys = { supplier_id: S, origin: "system" };
  const ext = (no) => ({ supplier_id: S, origin: "external", doc_no: no, doc_date: "2026-12-01", source_total: "107" });

  let d = await save(A, p1, sys, outside);
  const req = id();
  let r = await race("C1 the same click twice at once", true, () => issue(A, d, req), () => issue(B, d, req));
  record("C1 one PO, both get its number", r.ok && r.value.repeated === true, r.msg);

  d = await save(A, p1, sys, outside);
  r = await race("C2 two admins issue the same draft", true, () => issue(A, d), () => issue(B, d));
  record("C2 the second is refused", !r.ok && /โหลดหน้าใหม่/.test(r.msg), r.msg);

  let d1 = await save(A, p1, sys, outside), d2 = await save(A, p2, sys, outside), n1;
  r = await race("C3 two projects take a number at once", true, async () => { n1 = await issue(A, d1); }, () => issue(B, d2));
  record("C3 two different numbers", r.ok && n1.doc_no !== r.value.doc_no, r.msg);

  d1 = await save(A, p1, ext("EXT-1"), outside); d2 = await save(A, p2, ext("ext-1"), outside);
  r = await race("C4 one paper in two projects at once", true, () => issue(A, d1), () => issue(B, d2));
  record("C4 one of them only, the other is told where", !r.ok && /เอกสารนี้ใช้แล้ว: เลขที่ EXT-1/.test(r.msg), r.msg);
  const used = await rpc(A, "get_purchase_order", d1.id);
  r = await race("C5 the paper is freed while the other project issues", true, () => rpc(A, "void_purchase_order", d1.id, used.version, "x", id()), () => issue(B, d2));
  record("C5 then it can be used", r.ok, r.msg);

  // the same bytes in two projects; the PO in p1 gets another file while p2 uses the old one
  const doc = async (p, sha) => (await one(sup, "insert into project_documents_mf (project_id, doc_type, file_kind, mime_type, file_name, size_bytes, sha256, storage_path, uploaded_by) values ($1, 'purchase_order', 'pdf', 'application/pdf', $2, 10, $3, $4, $5) returning id", [p, `${sha.slice(0, 6)}.pdf`, sha, `${p}/${sha}.pdf`, ADMIN])).id;
  const sha = () => (id() + id()).replace(/-/g, "");
  const s1 = sha(), s2 = sha(), s3 = sha(), fa = await doc(p1, s1), fb = await doc(p1, s2), fa2 = await doc(p2, s1), fc = await doc(p1, s3), fc2 = await doc(p2, s3);
  const head = (v, f) => ({ ...ext(v.doc_no), document_id: f });
  const keep = (v) => v.lines.map((l) => ({ id: l.id, description: l.description, quantity: String(l.quantity), unit_price: String(l.unit_price), outside_reason: l.outside_reason }));
  d1 = await save(A, p1, { ...ext("EXT-A"), document_id: fa }, outside); await issue(A, d1);
  d2 = await save(A, p2, { ...ext("EXT-B"), document_id: fa2 }, outside);
  let pa = await rpc(A, "get_purchase_order", d1.id);
  const swap = (c, v, f) => rpc(c, "revise_purchase_order", v.id, v.version, head(v, f), keep(v), "x", id());
  r = await race("C10 the old file is used elsewhere while its PO gets another one", true, () => swap(A, pa, fb), () => issue(B, d2));
  record("C10 refused: it is still that paper", !r.ok && /EXT-A/.test(r.msg), r.msg);
  pa = await rpc(A, "get_purchase_order", d1.id);
  let d3 = await save(A, p2, { ...ext("EXT-C"), document_id: fc2 }, outside);
  r = await race("C11 a file new to both: a revision first", true, () => swap(A, pa, fc), () => issue(B, d3));
  record("C11 the PO that comes second is refused", !r.ok && /EXT-A/.test(r.msg), r.msg);
  const s4 = sha(), fd = await doc(p1, s4), fd2 = await doc(p2, s4);
  pa = await rpc(A, "get_purchase_order", d1.id);
  d3 = await save(A, p2, { ...ext("EXT-D"), document_id: fd2 }, outside);
  r = await race("C12 and the other way round", true, () => issue(A, d3), () => swap(B, pa, fd));
  record("C12 the revision is refused", !r.ok && /ใบอื่นแล้ว/.test(r.msg), r.msg);

  // a read by AI that never ended, against the file becoming a PO
  const pending = async (f) => (await one(sup, "insert into document_extractions_mf (document_id, method, status, model, est_cost_usd, created_by, created_at) values ($1, 'ai', 'pending', 'gpt-test', 0.05, $2, now() - interval '16 minutes') returning id", [f, ADMIN])).id;
  const finish = (c, x) => rpc(c, "ai_finish_read", x, { items: [] }, 10, 5, 0.01);
  const state = async (x) => (await one(sup, "select status from document_extractions_mf where id = $1", [x])).status;
  const other = async (no) => { const f = await doc(p1, sha()); await sup.query("update project_documents_mf set doc_type = 'other', file_kind = 'pdf' where id = $1", [f]); return { f, x: await pending(f), d: await save(A, p1, { ...ext(no), document_id: f }, outside) }; };
  let t = await other("EXT-E");
  r = await race("C13 the file becomes a PO while a late answer comes", true, () => issue(A, t.d), () => finish(B, t.x));
  record("C13 the answer is not stored", r.ok && r.value.status === "failed" && (await state(t.x)) === "failed", r.msg || JSON.stringify(r.value));
  t = await other("EXT-F");
  r = await race("C14 and the other way round", true, () => finish(A, t.x), () => issue(B, t.d));
  record("C14 the answer that was stored is set aside", r.ok && (await state(t.x)) === "discarded", r.msg);
  t = await other("EXT-G");
  const mode = (await one(sup, "select ai_extract_mode m from runtime_settings_mf")).m;
  await sup.query("update runtime_settings_mf set ai_extract_mode = 'live'");
  try {
    r = await race("C15 a new read is asked for while the file becomes a PO", true, () => issue(A, t.d), () => rpc(B, "ai_reserve_read", t.f, id(), "gpt-test", 0.05, 1));
    record("C15 no read of a PO", !r.ok && /อ่านด้วย AI ไม่ได้/.test(r.msg), r.msg);
  } finally { await sup.query("update runtime_settings_mf set ai_extract_mode = $1", [mode]); }

  const costs = await rpc(A, "save_project_costs", p1, [1, 2].map((k) => ({ source_type: "other", description: `ทาง ${k}`, quantity: "10", unit: "ใบ", unit_cost: "100", price_vat: "none" })), "central", [], id(), await rev(A, p1));
  const [a, b] = costs.ids;
  const set = (await rpc(A, "save_cost_set", p1, null, await rev(A, p1), "ตู้", [{ cost_id: a, option_no: 1 }, { cost_id: b, option_no: 2 }], 1)).id;
  d = await save(A, p1, sys, [line(a, 4)]);
  let v = await rev(A, p1);
  r = await race("C6 the option changes while it is being bought", true, () => issue(A, d), () => rpc(B, "choose_cost_option", set, v, 2));
  record("C6 refused: a PO points to the option", !r.ok && /ใบสั่งซื้อที่ใช้อยู่/.test(r.msg), r.msg);
  const bought = await rpc(A, "get_purchase_order", d.id);
  d2 = await save(A, p1, sys, [line(a, 1)]);
  r = await race("C7 buying an option that is being left", true, () => rpc(A, "move_purchases_and_choose_option", set, v, 2, [{ line_id: bought.lines[0].id, to_cost_id: b, plan_quantity: "4" }], id()), () => issue(B, d2));
  record("C7 refused: it is no longer in the plan", !r.ok && /ยังไม่ถูกเลือก/.test(r.msg), r.msg);

  // an admin loses the right while waiting for the lock
  d = await save(B, p1, sys, outside);
  await sup.query("begin");
  await sup.query("select 1 from projects_mf where id = $1 for update", [p1]);
  const waiting = outcome(issue(B, d));
  await new Promise((x) => setTimeout(x, 300));
  await sup.query("update profiles_mf set role = 'staff' where id = $1", [ADMIN]);
  await sup.query("commit");
  r = await waiting;
  await sup.query("update profiles_mf set role = 'admin' where id = $1", [ADMIN]);
  record("C8 the right is checked again after the wait", !r.ok && /Admin/.test(r.msg), r.msg || "issued");

  // both admins do everything at once on two projects sharing papers and numbers, for a while: no deadlock, and the numbers stay right
  let errors = {}, done = 0;
  const work = async (c, seed) => {
    const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 120; i++) {
      const p = rnd(2) ? p1 : p2;
      const o = await outcome((async () => {
        const list = (await rpc(c, "get_project_purchasing", p)).orders.filter((x) => x.status === "issued");
        const act = rnd(5);
        if (act < 2) return issue(c, await save(c, p, rnd(2) ? ext(`P-${rnd(4)}`) : sys, p === p1 && rnd(2) ? [line(b, 1 + rnd(3))] : outside));
        const t = list[rnd(list.length || 1)];
        if (act === 2 && t) return rpc(c, "void_purchase_order", t.id, t.version, "x", id());
        if (act === 3 && t) return rpc(c, "cancel_po_remaining", t.lines[0].id, t.version, "0.5", "x", id());
        return rpc(c, "choose_cost_option", set, await rev(c, p1), 1 + rnd(2));
      })());
      if (o.ok) done++; else errors[o.msg.replace(/PO-[\d-]+|P-\d|MF-?\S*|[\d.]+/g, "#")] = (errors[o.msg.replace(/PO-[\d-]+|P-\d|MF-?\S*|[\d.]+/g, "#")] ?? 0) + 1;
    }
  };
  await Promise.all([work(A, 11), work(B, 97)]);
  record(`C9 240 random commands from two admins, ${done} done: no deadlock`, done > 60 && !Object.keys(errors).some((m) => deadlock.test(m)), JSON.stringify(errors));
  record("C9 and every refusal was one of ours", Object.keys(errors).every((m) => /[ก-๙]/.test(m)), JSON.stringify(errors));
  const twice = await one(sup, "select (select count(*) from (select source_document_id from purchase_orders_mf where status <> 'void' and source_document_id is not null group by 1 having count(*) > 1) x) + (select count(*) from (select doc_no from purchase_orders_mf where origin = 'system' and doc_no is not null group by 1 having count(*) > 1) y) n");
  const lost = await one(sup, "select count(*) n from purchase_orders_mf p join purchase_order_lines_mf l on l.po_id = p.id where p.status = 'issued' and l.quantity > l.cancelled_quantity and l.cost_id is not null and l.cost_id not in (select mf_counted_costs(p.project_id))");
  record("C9 no paper or number twice, no line on a cost that isn't counted", Number(twice.n) === 0 && Number(lost.n) === 0, JSON.stringify([twice, lost]));
} catch (e) {
  record("no unexpected error", false, e.stack);
} finally {
  for (const c of [A, B, sup]) { await c.query("rollback"); await c.end(); }
}
for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : `\n      ${x.detail}`}`);
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
