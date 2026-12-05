# 🔍 WEB UI GAP AUDIT — WaselERP (2026-12-05)

> ✅ **تحديث 2026-12-06:** الفجوات G1–G10 **أُغلقت جميعها** (TD-92) — نماذج إنشاء/إجراءات موصولة بالـAPI + `tests/gaps/gaps-g1-g10.spec.ts` (10 اختبارات) والسوية الكاملة **20/20**. بنود الجودة Q1–Q4 تبقى مفتوحة (دفعات لاحقة).

> **السؤال:** كل شاشات الواجهة موجودة؟ فيه سطور ناقصة أو endpoints محاسبية/تشغيلية بلا زر في الواجهة؟
> **النطاق:** `apps/web/app/**/page.tsx` (42 صفحة) + `apps/web/components/screens/*.tsx` (49 شاشة مركّبة) + كل `@Post/@Put/@Delete` في `apps/api/src/modules` (292 endpoint كتابة).
> **المنهج:** مسح آلي (أرقام/مسارات/أزرار) + تحقق يدوي من الإيجابيات الكاذبة (template literals، `DeleteButton`، dynamic paths) قبل إدراج أي بند. لا يُعتبر «ناقصًا» إلا ما تأكد بـfile:line.

## 0) NUMS — صورة سريعة

| المقياس | القيمة |
|---|---|
| صفحات Next | **42** (منها 4 hubs تستدعي 49 screen component) |
| endpoints كتابة في الـAPI | **292** |
| مرشحين أوليين «بلا مستدعي ويب» | 65 → بعد تنظيم المسارات **40** → بعد التحقق اليدوي **10 فجوات مؤكدة + 4 تحت التحقق** |
| silent catches `catch(()=>{})` في الواجهة | **62** (POS 10 · الرئيسية 4 · InventoryScreen 4 · PartiesScreen 4) |
| ملفات اختبار e2e | **5** — **10 اختبارات** فقط (منها 2 لدورة المشتريات أُضيفت اليوم) ← تغطية ~10% من الشاشات |
| صفحات فيها تصدير/طباعة | **8 فقط من 42** |
| `data-testid` في كل الواجهة | **4** (قبل إضافة نماذج المشتريات) ← قابلية اختبار ضعيفة |

> ✅ **ملاحظة تصحيحية مهمة:** الصفحات قصيرة الأسطر (`warehouses` 108 · `tools` 73 · `accounting/securities` 41 · `warehouses/branch-transfers` 13) **ليست stubs** — هي hubs بسيطة تستدعي `components/screens/*`. تم استبعادها من الفجوات بعد فحص المكونات.

---

## 1) فجوات مؤكدة (بmenu أزرار ناقصة)

| # | الفجوة | الدليل الحرفي | الأثر | الأولوية |
|---|---|---|---|---|
| **G1** | ** عروض الأسعار وأوامر البيع لا يمكن إنشاؤها من الواجهة** | `apps/web/app/documents/page.tsx:65` (status) و`:78` (convert) فقط — **صفر** `POST /quotations` أو `POST /orders` في كل `apps/web` | دورة البيع النظامية (عرض سعر ← أمر بيع ← فاتورة) غير قابلة للتنفيذ من UI — POS يغطي البيع المباشر فقط | 🔴 عالية (B2B) |
| **G2** | **إشعارات دائن المبيعات (مرتجع آجل/جزئي) API فقط** | `POST /sales/credit-notes` و`/sales/credit-notes/:id/cancel` في `sales.slice.ts` — **صفر** إشارة في `apps/web` | مرتجع الكاشير موجود في POS، لكن إشعار دائن مستقل بلا شاشة | 🟠 متوسطة |
| **G3** | **إصدارات قوائم الأسعار API فقط** | `POST /pricing/versions` و`/pricing/versions/:id/approve` (`pricing.slice.ts`) — لا مستدعي ويب | قوائم الأسعار موجودة (`PricingScreen`) لكن اعتماد الإصدارات غير متاح من الواجهة | 🟠 متوسطة |
| **G4** | **استيراد أذون المخازن وسندات الجرد API فقط** | `POST /stock-vouchers/import-csv` · `POST /stock-counts/:id/import` — لا أزرار في `StockVoucherScreen`/`StockCountScreen` (استيراد الأصناف/الأطراف فقط موجود في `/tools`) | إدخال الجرد الجماعي بالExcel غير متاح من الشاشة | 🟠 متوسطة |
| **G5** | **طرق الشحن وأسعارها API فقط** | `POST /shipping/methods` · `POST /shipping/rates` — `/definitions` يعرض دول/مدن فقط | لا يمكن تعريف طريقة شحن/سعر جديد من الواجهة (يعتمد على الـseed فقط) | 🟠 متوسطة |
| **G6** | **الشحن: إنشاء/تحويل/تحرير حجز API فقط** | `/documents` يستدعي فقط `GET /shipments` + `PUT /shipments/:id` (status) — `POST /shipments/:id/convert`, `/status`, `/release-reservation`, `/release-expired-reservations` بلا مستدعي | إدارة الشحن الكاملة ( reserv. expiry) غير قابلة للتنفيذ من UI | 🟠 متوسطة |
| **G7** | **استثناءات مطابقة فواتير المشتريات API فقط** | `POST /purchases/invoices/:id/exception` (`purchase-match.slice.ts`) — لا مستدعي | معالجة فروق المطابقة تحتاج API | 🟡 منخفضة |
| **G8** | **تحويل بين حسابات الخزينة API فقط** | `POST /treasury/transfer` (`treasury.slice.ts`) —treasury يستخدم `/treasury/transactions` فقط | تحويل نقدي←بنكي من الشاشة غير متاح | 🟡 منخفضة |
| **G9** | **تعديل التذكير API فقط** | `PUT /reminders/:id` بلا مستدعي (الصفحة فيها إنشاء وحذف فقط: `reminders/page.tsx:67`) | لا تعديل لتذكير قائم | 🟡 منخفضة |
| **G10** | **راتب مفرد API فقط** | `POST /hr/salary` بلا مستدعي — HR يستخدم `/hr/payroll/generate` (توليد جماعي) | صرف راتب فردي بلا زر | 🟡 منخفضة |

## 2) تحت التحقق (قد تكون مغطاة بطرق بديلة — لم أُدرجها كفجوة)

| Endpoint | السبب |
|---|---|
| `PUT/DELETE /customer-groups/:id`, `PUT/DELETE /items/:id`, `DELETE /parties/:id`, `DELETE /stock-*/*` | `definitions/page.tsx:149` و`DeleteButton` يستدعيان مسارات ديناميكية `apiFetch(path, {method:'DELETE'})` — likely covered؛ يحتاج فحص حالة بـcase |
| `POST /print-agents/register` + heartbeat | تستدعيها خدمة **Print Agent** (`apps/print-agent`) مش الواجهة — **by design** |
| `PUT /branch-transfers/:id` و`DELETE...` | `BranchTransferScreen.tsx` فيه P5/U1/D2 — غالبًا dynamic paths |
| `PUT /stock-counts/:id` و`DELETE...` | `StockCountScreen.tsx` P4/U1/D1 — غالبًا dynamic paths |

## 3) فجوات الجودة والتغطية (ليست وظائف ناقصة)

| # | البند | الأرقام | التوصية |
|---|---|---|---|
| **Q1** | silent catches | **62** — POS 10 · الرئيسية 4 · `InventoryScreen` 4 · `PartiesScreen` 4 · `journals` 3 · `restaurant` 3 | TD-81 مفتوح أصلًا؛ استبدال `catch(()=>{})` برسالة مرئية على دفعات |
| **Q2** | اختبارات e2e | **5 specs / 10 tests** مقابل 42 صفحة + 49 شاشة — لا اختبارات لـ`warehouses`, `tools`, `accounting/securities`, `hr`, `maintenance`, `restaurant`, `pos`, `settings` | توسيع Playwright بنمط `purchase-cycle.spec.ts` (mock + positive/negative) |
| **Q3** | تصدير/طباعة | **8/42** صفحة فقط فيها CSV/Excel/طباعة | تعميم زر «تصدير CSV» على جداول التقارير والقيود |
| **Q4** | قابلية الاختبار | **4** `data-testid` في كامل الواجهة | إضافة testids للعناصر الحرجة (كل زر حفظ/حذف/اعتماد) |
| **Q5** | مسار مكرر | `/warehouses/branch-transfers` وتبويب `branch-transfers` داخل `/warehouses` يستخدمان نفس `BranchTransferScreen` | توحيد أو إزالة أحدهما (تقليل سطح صيانة) |

## 4) بنود مؤجلة معلنة (ليست فجوات حالية)

`TD-75` FEFO كامل · `TD-76/77` تنبيهات الصلاحية UI وNRV لكل فئة · `TD-80` ربط فاتورة المقدمة بـETA · `SALES-023` مؤجل بقرار المالك · `GAP-04/05` بوابات الضريبة (تحتاج اعتمادًا خارجيًا). الرجوع إلى `ERP-GAP-REGISTER.md` و`CLOSURE-CERTIFICATE.md`.

## 5) خطة المعالجة المقترحة (نطاقات منفصلة، كل واحد commit)

1. **P1 — G1**: نماذج إنشاء عرض سعر/أمر بيع في `/documents` بنفس نمط `components/purchases/PurchaseForms.tsx` + e2e.
2. **P2 — G2/G3/G5/G6**: إشعارات دائن المبيعات · اعتماد إصدارات الأسعار · طرق/أسعار الشحن · أزرار الشحن — commit واحد أو اثنين.
3. **P3 — G4/G7/G8/G9/G10**: استيراد الأذون، استثناءات المطابقة، تحويل الخزينة، تعديل التذكير، راتب مفرد.
4. **P4 — Q1/Q2/Q3/Q4**: حملة جودة (silent catches + testids + تغطية + تصدير).

---

### الأدلة والأساليب
- `node tools/../temp/audit-pages.js` → `page-audit.json` (42 صفحة، عمليات القراءة/الكتابة، أزرار، testids)
- `node tools/../temp/audit-deep.js` → `screen-audit.json` + `api-missing-ui.json` (49 شاشة، 292 endpoint)
- `node tools/../temp/audit-refine.js` → `api-genuine-gaps.json` (تنظيم template literals)
- تحقق يدوي: `git grep` لكل endpoint مرفوض + قراءة `documents/page.tsx`, `definitions/page.tsx:149`, `AttachmentsPanel.tsx:118`.
- **القاعدة الحاكمة:** لا يُصنَّف شيء ناقصًا إلا بسطر حرفي في الملف + غياب مؤكد لأي مستدعي (بما في المسارات الديناميكية).
