# Test Plan — /inventory/stocktakes

**Positive flow**
1. Stub `/warehouses`، `/hr/employees`، `/stock-counts`.
2. Open page.
3. Assert: `SC-1-2026-000001` and warehouse name visible.
4. Click the row → detail modal; assert blind flag and lines table render.
5. Click «جرد جديد» → create modal opens with blind-count checkbox.

**Negative flow**
1. Stub `/stock-counts` → HTTP 500.
2. Open page.
3. Assert: «تعذّر تحميل الجرد» visible — not an empty list.
