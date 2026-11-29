# Activity Log — branchId Rules

## Rule
`logActivity.branchId` is required for all business operations. `null` is allowed ONLY in these documented cases:

| Source | Reason | Registered |
|---|---|---|
| `backup.*` | Database-level operation, no branch scope | TD-62 |
| `catalog/items.*` | Items are company-level definitions, not branch-specific | TD-63 |
| Any other | **Must justify + get review** — pass `branchId: null` requires explicit case | TD-63 |

## Enforcement
Any new caller passing `branchId: null` outside (`backup`, `catalog/items`) must:
1. Add its source to this table with TD registration.
2. Include justification in commit message.

## Notes
- This file documents the *exception registry* only; it does not change runtime behaviour.
- The audit logger itself (`apps/api/src/common/audit.ts`) is intentionally untouched.
