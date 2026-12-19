# MINDFORM Projects — Phase 1 (Project Master & Project Detail)

Branch `feature/project-management-phase-1`. Not merged and not applied to production.

## 1. What changes for users

| Who | Journey |
|---|---|
| Admin | เมนู **โปรเจกต์** → **สร้างโปรเจกต์** → ค้นหา/เลือกลูกค้าที่มีอยู่ → ชื่อ สถานะ วันที่ ผู้รับผิดชอบ หมายเหตุ → บันทึก → ระบบสร้างรหัส `PJ-2569-0001` แล้วเปิดหน้ารายละเอียด |
| Admin / Staff | หน้ารายละเอียดโปรเจกต์: ข้อมูลโครงการ, รายการรอส่ง, รอบส่ง, ประวัติขายออกที่เชื่อมไว้ + ปุ่มลัดเปิดหน้าเดิมโดยเลือกลูกค้า/โปรเจกต์ไว้ให้ |
| Admin / Staff | ฟอร์มเดิม (แจ้งขายล่วงหน้า, ขายออก, แก้ไขทั้งสอง) มีช่อง **โปรเจกต์ (ไม่บังคับ)** แสดงเฉพาะโปรเจกต์ของลูกค้าที่เลือก — ไม่เลือก = บันทึกแบบเดิม พิมพ์ชื่อโปรเจกต์อิสระได้ |
| ระบบ | ขายออกจากรายการรอส่ง → ใช้โปรเจกต์ของรายการนั้น; สร้างรอบส่งจากกลุ่มที่เชื่อมโปรเจกต์ → รอบส่งเชื่อมโปรเจกต์เดียวกัน |
| Admin | หน้าลูกค้าแสดงโปรเจกต์ของลูกค้า + ปุ่มสร้างโปรเจกต์ |

ไม่มีในเฟสนี้: ใบเสนอราคา ต้นทุน จัดซื้อ Timeline เอกสาร บันทึกกิจกรรม (เป็น tab ใน prototype) — ไม่มี tab หลอก ไม่มีการ์ดเงิน ไม่มี % ความคืบหน้า

## 2. Migration — `supabase/migrations/20261219000000_projects_phase1.sql`

Forward-only and additive. It runs in a single transaction, is safe to re-run, and does not change or backfill any existing row.

| Object | Change |
|---|---|
| `project_counters_mf` (new) | yearly counter (BE year) for project codes; RLS on, no policy, no grants to anon/authenticated |
| `projects_mf` (new) | `id uuid PK`, `project_code unique` (set by trigger), `customer_id → customers_mf ON DELETE RESTRICT`, `name` (trimmed, not blank), `status` ∈ preparing/in_progress/delivered/closed/cancelled, `start_date`, `target_delivery_date` (≥ start), `responsible_user_id → profiles_mf`, `notes`, `created_by` (= auth.uid()), `created_at`, `updated_at` |
| trigger `projects_mf_before_write` | generates the code and protects id/code/created_*. Blocks changing the customer once records are linked; the error message says what to do |
| `stock_out_expected_mf`, `stock_out_mf`, `deliveries_mf` | `+ project_id uuid NULL → projects_mf ON DELETE RESTRICT` + partial index |
| trigger `mf_check_project_customer` (on the 3 tables) | rejects a project_id whose customer ≠ the row's `customer_name`. The message gives the cause and the fix (unlink first, or pick that customer's project) |
| `mf_user_directory()` (new) | returns only `id, full_name` of profiles, only to allowlisted users. Lets Staff see the "ผู้รับผิดชอบ" name (profiles_mf RLS otherwise shows only their own row) |

`customer_name` / `project_name` are kept as they are. When a project is picked, its name is stored in `project_name` as a snapshot, so prints, QR and history keep working. Renaming a project later does not rewrite those snapshots.

### Permissions (RLS + grants)

| Action | Admin | Staff (allowlist) | Signed-in, not allowlisted | anon |
|---|---|---|---|---|
| Read projects | ✅ | ✅ | ❌ (0 rows) | ❌ (no grant) |
| Create / edit / change status | ✅ | ❌ (RLS) | ❌ | ❌ |
| Delete project | ❌ (no DELETE grant; use "ยกเลิก") | ❌ | ❌ | ❌ |
| Link a project on expected/stock-out/delivery | ✅ | ✅ (same as existing table rights) | ❌ | ❌ |

`get_public_warranty`, QR tables, stock RPCs and conversion logic are untouched.

### Effects on existing functions

- Renaming a customer (customer page → `rename_customer_references`) still works with linked rows.
- If `rename_customer_project` (stock-out edit with "เปลี่ยนที่อื่นด้วย") would move linked rows to another **existing** customer, the whole call is refused and nothing changes. The screen shows the cause and how to fix it.
- In stock-out edit, changing only the project link no longer triggers the name-propagation rename. Otherwise picking a project would relabel other rows.
- Deleting a customer who has projects is blocked by the FK. The customer page now shows the reason; before, the delete error was ignored.

## 3. Release, backup and rollback

1. Owner approves the PR and this plan.
2. Before applying: record row counts of `stock_out_expected_mf`, `stock_out_mf`, `deliveries_mf` (read-only).
3. Owner applies the migration to MINDFORM (`bttgvxzbggexjazgyuhy`), e.g. `npx supabase db query --linked -f supabase/migrations/20261219000000_projects_phase1.sql` after confirming the linked ref.
4. Verify: counts unchanged, `project_id` all NULL, policies present (`select * from pg_policies where tablename = 'projects_mf'`).
5. Then merge the PR. The app code expects the new columns, so the **migration must be applied before the merge or deploy.**

Rollback:
- Preferred: revert the app commit. The new columns are nullable and the old code ignores them.
- `supabase/rollback/20261219000000_projects_phase1_rollback.sql` drops the new objects, but **refuses to run** if any project or link exists. Do not drop objects that hold real data without separate approval.

## 4. Known limitations / not in scope

- Old records are not matched to projects (Brief 4.4 #6). A read-only list of candidates can be a separate task.
- Delivery header edit has no project picker. A round is linked when it is created from a linked group, and existing rounds stay unlinked.
- Print pages, the warranty list, reports and the stock-out history list still show and group by names. Print output is unchanged on purpose.
- The "add item" candidates on delivery detail still come from the same customer (any project), as before.
