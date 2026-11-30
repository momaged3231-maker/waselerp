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

## Transaction-local audit context (TD-74)
When a value (e.g. caller IP) must reach an audit INSERT through several helper
calls, prefer a transaction-scoped session variable over widening internal
function signatures:

```ts
await client.query("SELECT set_config('wasel.ip',$1,true)", [input.ip]); // true = transaction-local
// …in any nested helper, same transaction:
NULLIF(current_setting('wasel.ip', true), '')
```

Rules: key must be `wasel.<name>`; always use `is_local = true`; read with
`NULLIF(..., '')` so an unset key stays `NULL`. Used in `common/posting.ts` for
`period.backpost` (TD-62). TD-74 stays open until this pattern is reused in a
second module.

## branch_transfer Activity Semantics

Action: `stock.branch_transfer.{approve|receive|cancel}`

| Operation | branchId in activity_log | Reason |
|---|---|---|
| `approve` | `from_branch_id` | Approver is acting on source branch to release stock |
| `receive` | `to_branch_id` | Receiver is acting on target branch to accept stock |
| `cancel` | `from_branch_id` | Canceller is acting on source branch to abort transfer |

Rationale: activity_log records the branch **where the action was taken**, not
the branch where the document originates. Transfer crosses two branches; the
branchId follows the actor's branch context. Verified against
`modules/inventory/branch-transfer.slice.ts` (lines ~498, ~609, ~703).
