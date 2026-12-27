-- F3 — three seeded roles were missing permissions their screens already call:
--   * أمين المخزن (StoreKeeper) reads supplier/customer lists on the claims and
--     supplier-statement screens → parties.view.
--   * الكاشير (Cashier) sees the low-stock card and the reorder badge → stock.view.
--   * مندوب المبيعات (SalesRep) opens and closes a shift and moves cash → cash.manage.
-- seed-data.ts carries the same grants for new companies; this migration brings
-- existing company schemas in line. Schema-agnostic: it runs on the search_path
-- selected by the migrator.
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
  FROM roles r
  JOIN permissions p ON p.code IN ('parties.view', 'stock.view', 'cash.manage')
 WHERE (r.name_en = 'StoreKeeper' AND p.code = 'parties.view')
    OR (r.name_en = 'Cashier'     AND p.code = 'stock.view')
    OR (r.name_en = 'SalesRep'    AND p.code = 'cash.manage')
ON CONFLICT DO NOTHING;
