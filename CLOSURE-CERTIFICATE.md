# WaselERP — Closure Certificate

> **♻️ REOPENED 2026-12-05 (owner decision):** production go authorized — cloud API (VPS/Render) + existing Supabase DB with explicit wipe + fresh empty data. Runbook: `docs/PRODUCTION-ROLLOUT.md`. Security gate in §0 of the runbook is mandatory before first real login.

Date: 2026-12-05
Status: **Functionally complete. No open critical bugs.** Test campaign 6/6 closed (`230730f` → `3bec982`) · reorg + token redaction closed (`5ce7263` → `a477230`) · `posting.ts` 0/0 · smoke 606/606.

**Security — TD-48: CLOSED (2026-12-05, verified with literal numbers):**
- `curl_code` = **401** — old leaked token (`sbp_oaut…`, extracted from history blob `69e2aa7:apps/api/apply-p5b.js`) tested live against `GET https://api.supabase.com/v1/projects` → revoked.
- `rotated` = **yes** — replacement token active (200). Hygiene note (non-blocking): second token was chat-exposed → additional rotation recommended (owner).
- `audit_clean` = **clean** — owner-verified Supabase Audit Log from first appearance (2026-11-14) to revocation moment; no suspicious activity.
- HEAD redacted of the live token text (`a477230`); history rewrite/force-push optional and no longer necessary once the token is revoked.

**Deferred / documented (not open bugs)** — all registered in `ERP-GAP-REGISTER.md` with rationale:
TD-89 (GL reconciliation report — pre-close, monthly) · TD-90 (PGlite test-run timeout docs) · SALES-023 (Unbilled/Deferred) · TD-75 (FEFO full batches) · TD-76/77 (alerts UI, NRV per-category) · TD-80 (ETA advance-invoice linkage) · TD-81/82/83/84 (AI-SLOP hygiene backlog).

**Reopen triggers:** Supabase production go (→ full security review) · tax-authority objection (→ §14 new opinion) · B2B > 15% of sales (→ SALES-023) · user-driven feature request (→ new scope + acceptance criteria).
