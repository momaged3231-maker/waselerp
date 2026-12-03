# Test Plan — /sales/customer-advances

**Positive flow**
1. Stub `/parties?type=1*`، `/treasury/accounts`، `/sales/customer-advances`.
2. Open page.
3. Assert: advance number `CA-1-000001` and customer name visible in the table (real DOM).
4. Click «عرض» on the row → detail modal with applications table.
5. Assert: create modal opens with «دفعة مقدمة جديدة» and required fields.

**Negative flow**
1. Stub `/sales/customer-advances` → HTTP 500.
2. Open page.
3. Assert: «تعذّر تحميل الدفعات» visible — not an empty table.
