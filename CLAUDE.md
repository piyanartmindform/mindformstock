# CLAUDE.md — MINDFORM Stock & Warranty Management System

@AGENTS.md

Read and follow AGENTS.md before making any changes. It is the shared, authoritative development, security, and release policy for Claude Code and Codex. This file provides product and design context; do not treat old SQL, example schemas, or historical MVP plans as instructions to change the live system.

## Project overview

ระบบจัดการสต็อกสินค้าของบริษัท **MINDFORM** สำหรับสินค้านำเข้าจากต่างประเทศ ที่รับมาปรับปรุง/ประกอบให้สมบูรณ์แล้วขายต่อ ครอบคลุม spare parts, ชิ้นส่วนขนาดใหญ่ และโครงสร้างเฟอร์นิเจอร์ เช่น โต๊ะทำงาน พร้อมระบบรับประกันผ่าน QR Code และเอกสารจัดส่ง

**Brand color:** #2B9ED4 (MINDFORM Blue). รูปแบบ modern, clean, balanced และ reliable.

## Current architecture (post-migration)

| Layer | Technology |
|---|---|
| Frontend | Next.js App Router / React / TypeScript (verify version in package.json) |
| Backend/DB/Auth/Storage | Dedicated MINDFORM Supabase project, not shared with WMSPRO |
| Styling | Tailwind CSS |
| QR | qrcode and existing QR scanning components |
| Deploy | Vercel mindformstock; production: https://mindformstock.vercel.app |

- Repository: piyanartmindform/mindformstock. Application source is under src/; SQL under supabase/ and historical schema files at root. Use actual route files and existing implementations, not an old proposed page tree.
- Supabase project ref: bttgvxzbggexjazgyuhy. Tables retain existing public schema and names (including *_mf and mf_authorized_users). Do not create a new inventory_mf schema or rename existing tables as part of unrelated work.
- Environment variable names: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (server only), NEXT_PUBLIC_APP_URL. Never include real values of credentials in documentation or code.
- Use the existing @supabase/ssr pattern with Next.js App Router. See AGENTS.md for OAuth, RLS, secrets, and deployment restrictions.

## UX/UI — Mobile-first design

> Staff ใช้งานในโกดัง/หน้างาน มือถือคือ primary device — ทุก UI ต้องใช้งานด้วยนิ้วโป้งได้ดี รักษาความสอดคล้องของทั้งระบบ

### Layout & navigation
- Bottom navigation for staff: Dashboard / Stock In / Stock Out / QR scanning, following actual existing routes.
- Admin sidebar collapsible on tablet/desktop; no essential interaction requires hover.
- Dashboard: card layout, one column on mobile and two to three on larger screens. Show low-stock alerts prominently and inventory figures legibly.

### Touch & forms
- Aim for 48px minimum tap targets, generous spacing, clear labels and mobile-friendly input sizes.
- Prefer native select/date picker where appropriate; avoid complicated dropdowns on mobile. Use a sticky full-width primary CTA when appropriate (e.g. บันทึกรับเข้า).
- Split long forms into simple steps only if useful. Use numeric input mode for quantities; reuse existing customer/project selection patterns and validation.
- Preserve data relationships across screens; do not fix a single view in isolation if related documents, stock summaries, or reports would become inconsistent.

### Typography, accessibility & responsiveness
- Body text typically 16px or more on mobile. Use accessible contrast (target 4.5:1 for normal text).
- Primary #2B9ED4, success #22C55E, warning #F59E0B, danger #EF4444; status must not rely on color alone.
- Mobile-first breakpoints: default, sm:640px, md:768px, lg:1024px; follow existing Tailwind config.
- Maintain MINDFORM logo, consistent hierarchy, clear action/state feedback, and compact but readable layouts.

### QR, warranty & print
- Mobile-first public warranty screen, with clear warranty status. Keep its privacy boundary in AGENTS.md: only approved minimal product/warranty fields, never customer/project/notes.
- QR identifiers and live links must remain stable. Use production domain for live labels; do not silently regenerate or invalidate labels already in use. Match the identifier format implemented in current code.
- Labels must preview on mobile and scan reliably (aim for a clear QR of at least 200×200px on the print preview where practical). Use print CSS to hide navigation and preserve labels, essential text and MINDFORM branding.
- Delivery document/work order print and PDF previews must keep customer information restricted, print layout legible, Thai/English behavior consistent, and existing document numbering/order intact.

## Product & business rules

- Roles: authorized Admin and Staff use the existing role checks; customers may access only the public minimal warranty view without login. Actual enforced permissions are authoritative. Do not grant permissions based only on UI or a Google sign-in.
- Product catalog: categories (spare parts, large parts, furniture structures), products/models, multiple images where supported, units, minimum stock, warranty defaults, active status, and history.
- Stock in: record quantity, date, source/supplier, notes and history. Stock out: record quantity, date, customer/project, other permitted fields, and history. Keep expected movements, confirmed movements and conversions distinct. Do not double-count planned stock, confirmation, or QR registration.
- Preserve existing stock accounting logic and invariants. QR generation alone must not reduce stock; confirm inventory movement through the current stock-out/conversion flow. Verify changes against actual transaction functions/triggers and reports before altering stock calculations.
- QR/warranty: support existing batch printing, registration, QR lookup, transaction associations and warranty behavior. Do not impose the legacy MVP assumption that QR can be created only after sale. Preserve current ID formats, unique identifiers, non-warranty cases, purchase/expiry dates and historical records.
- Low stock: current stock at or below configured minimum is a warning; use the implemented calculation consistently. Dashboard and reports should reflect the same validated data.
- Customer, delivery rounds, delivery items/links and documents: keep existing relationships, sort order, document numbering and PDF/print features consistent. Keep customer/project data in authorized internal views, not public warranty responses.
- Prefer soft deletion/inactive flags where supported to preserve history. Do not delete historical stock, warranty, delivery, or auth records without a reviewed migration and explicit approval.
- Any new notification, CSV/export, or other feature should be based on the owner's request and verified current implementation, not inferred from old roadmap checkboxes.

## Workflow for Claude Code

Follow the branch → checks → PR → Vercel Preview → owner approval → Production verification process in AGENTS.md. No direct push to main or production deployment before approval. Do not connect to WMSPRO for development. Do not use Preview to write test records into Production. Report actual checks and limitations honestly; never claim an untested feature passed.
