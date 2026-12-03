# Test Plan — /purchases/supplier-statement

**Positive flow**
1. Stub `GET /parties?type=2*` with one supplier.
2. Stub `GET /purchases/suppliers/1/statement*`.
3. Open page, select supplier, click «عرض الكشف».
4. Assert: supplier name visible; sections «أعمار الذمم والفواتير المفتوحة»، «مذكرة GRNI»، «السلف المقدمة» visible.
5. Assert: invoice number and remaining amount rendered (real DOM, not mock-only).

**Negative flow (silent-catch guard)**
1. Stub statement endpoint → HTTP 500.
2. Select supplier, click «عرض الكشف».
3. Assert: error text visible — the page must NOT silently stay empty.
