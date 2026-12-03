# Test Plan — /accounting/budgets

**Positive flow**
1. Stub `/accounting/accounts`، `/accounting/cost-centers`، `/accounting/budgets`.
2. Open page.
3. Assert: budget name and year visible in the table (real DOM).
4. Click row → detail modal; assert «عرض Budget vs Actual» button exists.
5. Click «موازنة جديدة» → line editor modal with «+ سطر».

**Negative flow**
1. Stub `/accounting/budgets` → HTTP 500.
2. Open page.
3. Assert: «تعذّر تحميل الموازنات» visible — not an empty list.
