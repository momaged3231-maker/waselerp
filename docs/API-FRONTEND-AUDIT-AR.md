# تدقيق ربط الـ API بالواجهة — waselerp
**الالتزام المدروس:** `529627e` (Merge PR #1: fix the 11 audit findings) — نسخة `main` المنشورة.
**تاريخ التدقيق:** 27 ديسمبر 2026. **نوع العمل:** قراءة فقط، لم يُعدَّل أي كود تطبيقي.
**الأرقام:** 537 مسار API (في 47 ملف controller)، و582 نداء من الواجهة (في 103 ملف).

## الملخص السريع

الربط في المشروع سليم في الغالبية: 440 مسار من 537 لها نداء من الواجهة. لكن فيه **أربع حالات نداء بيضرب 404** في شاشات موجودة في القائمة ومستخدمة فعلاً (تحويل شحنة لفاتورة، تحرير حجز، سندات الجرد، اختيار فاتورة في الإشعارات الدائنة ودفعات العملاء)، و**97 مسار موجود في السيرفر بلا أي شاشة** (منها تقارير جاهزة ومطابقة ثلاثية ومرتجع مبيعات)، و**266 حالة صلاحية** فيها الشاشة مفتوحة لدور معيّن لكن العملية نفسها محجوبة عنه، وأغلبها بيفشل بصمت لأن الواجهة بتعمل `.catch(() => {})`.

## منهجية العمل

1. استُخرجت كل الـ controllers من `apps/api/src/modules/**` (الـ decorators `@Controller` و`@Get/@Post/@Put/@Patch/@Delete` مع `@RequirePermissions`/`@RequireAnyPermission`/`@Public`) — 537 مسار.
2. استُخرجت كل نقاط النداء في الواجهة: `apiFetch(...)` في `apps/web` (572 نداء) و`fetch` المباشر (10).
3. طابقت المسارات بعد تسوية المعاملات (`:id` ↔ `${...}`) وشرائط الاستعلام، واعتبرت النداء غير مطابق لو اختلف المسار أو الفعل.
4. راجعت الصلاحيات مقابل الأدوار المزروعة فعلياً في `apps/api/src/cli/seed-data.ts` (مدير النظام، محاسب، كاشير، مندوب مبيعات، أمين مخزن) وبوابة القائمة في `apps/web/components/AppShell.tsx`.
5. لم يُشغَّل التطبيق على قاعدة بيانات حقيقية؛ كل الاستنتاجات من قراءة الكود.

## 2) نداءات الواجهة التي لا تجد مساراً (404 / اختلاف فعل أو مسار)

هذه أخطر مجموعة: الشاشة مفتوحة، الزر موجود، والنداء بيرجع 404.

| # | الشاشة | النداء في الواجهة | المسار الحقيقي | الأثر |
|---|---|---|---|---|
| 1 | العروض والأوامر → الشحنات | `POST /shipments/:id/convert` — `apps/web/app/documents/page.tsx:36` | `POST /orders/:id/convert` — `documents.slice.ts:869` | زر «تحويل لفاتورة» في تبويب الشحنات لا يعمل أبداً (404). |
| 2 | العروض والأوامر → الشحنات | `POST /shipments/:id/release-reservation` — `documents/page.tsx:36` | `POST /orders/:id/release-reservation` — `documents.slice.ts:881` | زر «تحرير الحجز» لا يعمل. |
| 3 | العروض والأوامر → الشحنات | `POST /shipments/release-expired-reservations` — `documents/page.tsx:40` | `POST /admin/jobs/release-expired-reservations` — `documents.slice.ts:900` | زر «تحرير الحجوزات المنتهية» لا يعمل. |
| 4 | سندات الجرد | `GET /warehouses` — `apps/web/app/inventory/stocktakes/page.tsx:43` | `GET /catalog/warehouses` — `catalog.slice.ts:314` | الصفحة تفشل في تحميل المخازن والموظفين ولا يمكن إنشاء جرد من الواجهة. |
| 5 | إشعارات دائنة (موردون) | `GET /invoices?partyId=..&invoiceType=2` — `apps/web/app/purchases/credit-notes/page.tsx:38` | `GET /purchases/invoices` — `sales.slice.ts:2432` | قائمة فواتير المورد فاضية دائماً، فلا يمكن ربط إشعار دائن بفاتورة شراء. |
| 6 | دفعات مقدمة من العملاء | `GET /invoices?partyId=..` — `apps/web/app/sales/customer-advances/page.tsx:62` | `GET /sales/invoices` — `sales.slice.ts:2280` | قائمة فواتير العميل فاضية دائماً، فلا يمكن تخصيص دفعة على فاتورة. |

**ملاحظة على البندين 5 و6:** بعد تصحيح المسار، الفلتر نفسه مكتوب بأسماء حقول خاطئة (`paid_amount` / `total_amount` / `invoice_type`) بينما `GET /sales/invoices` بيرجّع camelCase (`paidAmount` / `totalAmount` / `invoiceType` — `sales.slice.ts:1944-1951`). يعني حتى بعد تصحيح المسار لازم يتصلح الفلتر كمان، وإلا القائمة تفضل فاضية.

### اختلافات فعل/مسار أخرى

- `apps/web/app/documents/page.tsx:55` بيبني المسار ديناميكياً `/${tab}` و`${tab}` تشمل قيماً ليست مسارات في الـ API أصلاً (مثل `settings`, `admin`…) — لكن التبويبات الفعلية المستخدمة هي quotations/orders/shipments وهي موجودة.
- كل نداءات `/pos/kitchen`, `/sales/print-context`, `/stock-counts?status=`, `/checks?`, `/crm/leads?` مبنية بـ template strings؛ تم التحقق يدوياً من وجود كل مسار منها وهي سليمة.

## 1) مسارات موجودة في الـ API بلا أي نداء من الواجهة

97 مساراً بهذه الحالة. مش كلها مشكلة: بعضها تفاصيل (`/:id`) الواجهة بتقرأ بياناتها من القائمة، وبعضها يُستدعى من وكيل الطباعة (print-agent) مش من الويب. الجدول الكامل في الملحق أ، وهذا تصنيف المهم منها:

| المسار | الصلاحية | الحكم |
|---|---|---|
| `GET /accounting/reports/reconciliation` — `accounting.slice.ts:3089` | accounting.view | **مؤكد**: تقرير مطابقة كامل (من commit d4fde7a) بلا أي شاشة ولا ذكر في الواجهة إطلاقاً. |
| `GET /sales/reports/returns` + `GET /sales/reports/credit-notes` — `sales.slice.ts:2363, 2405` | sales.view | **تقريران جاهزان بتصدير CSV** (مرتجع مبيعات، إشعارات دائنة) بلا شاشة ولا رابط. |
| `GET /purchases/reports/grni-aging` + `GET /purchases/reports/grn-variance` — `purchase-match.slice.ts:381, 397` | purchases.view | تقارير استحقاق واستلام بلا شاشة. |
| `GET /purchases/invoices/:id/match` — `purchase-match.slice.ts:360` | purchases.view | المطابقة الثلاثية (3-way match) موجودة في السيرفر وشاشتها غير موجودة. |
| `GET /accounting/reports/budget-alerts` — `accounting.slice.ts:3201` | accounting.view | تنبيهات تجاوز الموازنة بلا شاشة. |
| `POST /accounting/journals/:id/post` — `accounting.slice.ts:2839` | accounting.post | ترحيل قيد يدوي من الواجهة غير متاح؛ شاشة القيود (`/accounting/journals`) بتعمل void فقط. |
| `GET /parties/:id/statement` — `parties.slice.ts:480` | parties.ledger | كشف حساب طرف بلا شاشة (الموجود كشف مورد فقط). |
| `POST /purchases/receipts/:id/reverse` — `purchase-receipt.slice.ts:507` | purchases.receive | عكس محضر استلام غير متاح من الواجهة. |
| `GET /maintenance/reports/warranty` — `maintenance.slice.ts:1123` | maintenance.view | تقرير ضمان بلا شاشة. |
| `GET /reports/branch-transfers/suspense` — `reports.slice.ts:619` | reports.view | تقرير تحويلات معلّقة بلا شاشة. |
| `PUT /admin/users/:id` — `admin.slice.ts:394` | users.manage | تعديل بيانات مستخدم غير متاح (الشاشة بتعمل إنشاء + قيود فقط). |
| `POST /print-agents/*` (register/heartbeat/jobs) — `print-agents.slice.ts:188-200` | عام + توكن وكيل | طبيعي: تُستدعى من `apps/print-agent` وليس من الويب. |
| `GET/PUT /hr/employees/:id`, `PUT /hr/departments/:id` | hr.view/manage | لا شاشة تعديل؛ الشاشة بتعمل إنشاء وحذف فقط. |
| `GET /catalog/categories/tree`, `PUT/DELETE /catalog/categories/:id`, `DELETE /catalog/units/:id` | categories/units.manage | شاشة التعريفات لا تستخدمها (تستخدم `/catalog/categories`). |

**بنود من قائمة «تأكيد أو نفي»:**
- `GET /accounting/reports/reconciliation` بلا شاشة → **مؤكد**.
- `parties.paymentTermsDays` → **مؤكد**: الـ API بيقبله ويحفظه ويرجّعه (`parties.slice.ts:31,66,123-155`)، ومفيش أي إشارة له في `apps/web` (بحث كامل: صفر نتيجة). الأثر مش شكلي: `sales.slice.ts:616` بيستخدم `payment_terms_days` في حساب تاريخ الاستحقاق، وبما إن مفيش شاشة بتضبطه القيمة دائماً 0.
- قائمة الإشعارات الدائنة للموردين (`/purchases/credit-notes`) بلا مدخل في القائمة → **مُنفي**: لها مدخل في `AppShell.tsx:61` بصلاحية `purchases.approve_payment`، والصفحة موجودة وتعمل.
- استلام المشتريات كإجراء «استلام» داخل أمر الشراء → **مؤكد**: `apps/web/app/purchases/purchase-orders/page.tsx:58` زر «استلام» يفتح `NewReceiptModal`، ومفيش شاشة استلام مستقلة.
- نقاط تسجيل وكيل الطباعة عامة ومحصورة بالشركة الافتراضية → **مؤكد جزئياً**: كل نقاط الوكيل `@Public` (بدون JWT) لكنها محمية بسر مشترك `WASEL_AGENT_SECRET` (`print-agents.slice.ts:15-33`)، ولو السر غير مضبوط ترفض التسجيل. الحصر بالشركة الافتراضية صحيح: النقاط العامة لا تمرّ بـ tenant scope في `DatabaseService` فتعمل على `search_path` الافتراضي (`database.service.ts:63`).
- حركات الجرد والتسويات بدون قيد محاسبي → **مؤكد للتسويات، منفي لسندات الجرد**: سند الجرد عند الاعتماد بيعمل `postJournal` بنوع 7 (`stock-count.slice.ts:585-616`)، لكن التسوية اليدوية عبر `POST /inventory/operations` (operationType 2 و3) بتحرّك المخزون بدون أي قيد (`inventory.slice.ts:261-330`؛ `postJournal` مستخدم فقط في NRV).

## 3) مسارات تناديها الواجهة لكن الدور الحالي لا يستطيع الوصول إليها

المقارنة بين بوابة القائمة (`AppShell.tsx`) والصلاحية المطلوبة في الـ API، على الأدوار المزروعة فعلاً. الحالات أدناه هي التي **لا تحجبها الواجهة بزر `can(...)`**، أي أن المستخدم يرى الشاشة ثم يفشل الطلب بـ 403 وغالباً بصمت.

| الدور | الشاشة | العملية | الصلاحية المطلوبة | ملاحظة |
|---|---|---|---|---|
| كاشير | الرئيسية `/` | `GET /reports/top-items`, `GET /reports/sales-by-hour` | reports.view | الأكثر مبيعاً وتوزيع الساعات يظهران فاضيين دائماً؛ النداء داخل `.catch(() => {})` (`app/page.tsx:22-23`). |
| كاشير | الرئيسية `/` | `GET /inventory/balances?lowStock=true` | stock.view | كارت «نواقص المخزون» فاضي دائماً (`app/page.tsx:24`). |
| كاشير | المطاعم `/restaurant` | `GET /pos/tables`, `/pos/halls`, `/pos/modifiers`, `/pos/settings` | items.manage | بوابة القائمة `pos.operate`؛ الكاشير يفتح الشاشة فلا تُحمَّل الطاولات ولا الصالات. |
| كاشير | دفعات العملاء `/sales/customer-advances` | `GET /sales/customer-advances` (+ `/:id`, `POST`) | sales.manage | البوابة `sales.view`؛ الصفحة تُفتح وكل تحميل يفشل. |
| كاشير | الفواتير `/invoices` | `PUT /sales/invoices/:id`, `POST /zatca/invoices/:id/generate|submit` | sales.manage | أزرار التعديل والفاتورة الإلكترونية تفشل. |
| كاشير | الشل العام `AppShell` | `GET /inventory/reorder-alerts` | stock.view | شارة التنبيهات في الهيدر تفشل لكل كاشير (`AppShell.tsx:135`). |
| مندوب مبيعات | فترات العمل `/shifts` + الخزينة | `POST /treasury/shifts/open|close`, `POST /treasury/transactions` | cash.manage | المندوب عنده `cash.view` فقط؛ فتح/إغلاق وردية وحركة خزينة يفشلان. |
| مندوب/محاسب | تنبيهات الصلاحية `/inventory/expiry-alerts` | `POST /inventory/operations` | stock.manage | زر الإعدام/التسوية يفشل رغم أن الصفحة مفتوحة بـ `stock.view`. |
| مندوب/محاسب | فحص NRV `/inventory/nrv-test` | `GET/PUT /admin/settings`, `POST /inventory/nrv-test` | settings.manage / stock.manage | الصفحة كلها معطّلة عملياً لغير المدير. |
| أمين مخزن | سندات الجرد `/inventory/stocktakes` | `GET /hr/employees` | hr.view | قائمة الموظفين تفشل (إضافة إلى مشكلة `/warehouses`). |
| أمين مخزن | أوامر الشراء `/purchases/purchase-orders` | `GET /orders`, `POST /orders/:id/status|convert` | sales.view / sales.manage | أمين المخزن هو من يستلم البضاعة لكنه لا يستطيع حتى عرض أوامر الشراء. |
| أمين مخزن | مطالبات الموردين + كشف المورد | `GET /parties` | parties.view | قوائم الموردين فاضية. |
| أمين مخزن | الأصول الثابتة `/accounting/assets` | `GET /treasury/accounts`, `GET /parties` | cash.view / parties.view | قوائم الحسابات والجهات فاضية. |
| محاسب/كاشير/مندوب | البيانات الأساسية `/definitions` | `GET /shipping/countries|cities` | settings.manage | تبويب الشحن لا يعمل لغير مدير النظام. |
| محاسب | الفواتير `/invoices` | `POST /zatca/invoices/:id/generate|submit` | sales.manage | الفاتورة الإلكترونية محجوبة عن المحاسب. |
| الكل | مكوّنات سريعة (`EntityCombobox`) | `POST /parties`, `POST /items` | parties.manage / items.manage | إنشاء طرف/صنف من نفس القائمة أثناء الفاتورة يفشل لدور لا يملك الصلاحية. |

**نمط متكرر:** الـ API بيطلب صلاحية إدارة (`*.manage`) لعمليات القراءة المساعدة (قوائم المخازن، الموظفين، الجهات، الحسابات)، بينما الشاشة مبنية على صلاحية عرض. القاعدة المقترحة: أي `GET` تستخدمه شاشة كبيانات مرجعية يفتح بـ `*.view`، ويبقى `*.manage` للكتابة.

الجدول الكامل (266 حالة عبر خمسة أدوار) في الملحق ج.

## 4) شاشات تقرأ أو تكتب حقلاً لا يقرأه/يكتبه الـ API

| الشاشة | ما تقرأه الواجهة | ما يرجّعه الـ API | الأثر |
|---|---|---|---|
| دفعات العملاء — `sales/customer-advances/page.tsx:64,103,202` | `paid_amount`, `total_amount`, `invoice_type`, `invoice_id`, `invoice_no` | `paidAmount`, `totalAmount`, `invoiceType`, `invoiceId`, `invoiceNo` (`sales.slice.ts:1944-1951`) | الفلتر لا يمرّر أي فاتورة، والقائمة تعرض «undefined». |
| تقرير الصلاحية — `components/screens/ExpiryReportScreen.tsx:24,30,62` | `daysLeft`, `onHand`, `code`, `name`, `serialNo` | `daysToExpiry`, `batchQty`, `itemName`, `expiryDate` (`inventory.slice.ts:188-191`) | عدد المنتهي = 0 دائماً وملف CSV بأعمدة فاضية. (الصفحة `/inventory/expiry-alerts` نفسها سليمة لأنها تقرأ الشكل الجديد.) |
| إشعارات دائنة — `purchases/credit-notes/page.tsx` | `credit_note_id` (snake_case) | `SELECT c.*` يرجّع snake_case | متوافق — ليس خطأ. |

**ملاحظة منهجية:** التدقيق الحقلي الكامل (كل عمود تقرأه كل شاشة مقابل كل alias في SQL) يحتاج تشغيل التطبيق على قاعدة بيانات وقاعدة بيانات مزروعة لمقارنة الشكل الفعلي للاستجابة. هنا غطّيت الحالات التي يمكن إثباتها ثابتاً من الكود، وهي الحالتان أعلاه.

## الترتيب المقترح للإصلاح

### عاجل — يكسر دورة عمل حقيقية (أقل من ساعة إصلاح لكل بند)
1. `POST /shipments/...` → `/orders/...` في صفحة العروض والأوامر (3 أزرار ميتة). `documents/page.tsx:36,40`.
2. `GET /warehouses` → `GET /catalog/warehouses` في سندات الجرد. `stocktakes/page.tsx:43`.
3. `GET /invoices` → `/purchases/invoices` و`/sales/invoices` في صفحة الإشعارات الدائنة ودفعات العملاء، مع تصحيح أسماء الحقول (`paidAmount`/`totalAmount`/`invoiceType`).
4. فتح قراءات البيانات المرجعية بـ `*.view` بدل `*.manage` (مخازن، موظفون، جهات، حسابات) — يفتح 3 شاشات لأمين المخزن والمحاسب.
5. إضافة `hr.view` أو استثناء لقراءة الموظفين في شاشات المخزون.

### مهم — وظائف مبنية ولا يعرفها أحد
6. شاشة لتقرير مطابقة الحسابات `GET /accounting/reports/reconciliation`.
7. شاشة/رابط لتقريري مرتجع المبيعات والإشعارات الدائنة (فيهم تصدير CSV جاهز).
8. شاشة للمطابقة الثلاثية `GET /purchases/invoices/:id/match` + تقريري GRNI.
9. ضبط `paymentTermsDays` في شاشة العملاء/الموردين (بيأثر على تاريخ الاستحقاق).
10. عكس محضر استلام (`POST /purchases/receipts/:id/reverse`) وترحيل قيد يدوي (`POST /accounting/journals/:id/post`).

### متوسط — اتساق وأمان بيانات
11. قيد محاسبي للتسويات اليدوية `POST /inventory/operations` (حالياً بتحرّك المخزون بلا أثر محاسبي).
12. توحيد بوابة الشاشات: `can('...')` في كل مكان بدل `.catch(() => {})` الصامت، وإظهار رسالة «لا تملك صلاحية» بدل صمت.
13. `PUT /admin/users/:id` وتعديل الموظف/القسم/الفئة/الوحدة — مسارات موجودة بلا شاشة.

### منخفض — كود ميت بلا ضرر
14. مسارات التفاصيل غير المستخدمة (`/accounting/accounts/:id`, `/pricing/lists/:id`, `/treasury/shifts/:id` …) — يمكن تركها.

---

## الملحق أ — كل مسارات الـ API
| # | الفعل | المسار الكامل | الصلاحية | الملف:السطر |
|---|---|---|---|---|
| 1 | GET | `/accounting/accounts` | accounting.view | `accounting/accounting.slice.ts:2733` |
| 2 | POST | `/accounting/accounts` | accounting.manage | `accounting/accounting.slice.ts:2745` |
| 3 | DELETE | `/accounting/accounts/:id` | accounting.manage | `accounting/accounting.slice.ts:2757` |
| 4 | GET | `/accounting/accounts/:id` | accounting.view | `accounting/accounting.slice.ts:2739` |
| 5 | PUT | `/accounting/accounts/:id` | accounting.manage | `accounting/accounting.slice.ts:2751` |
| 6 | GET | `/accounting/budgets` | accounting.view | `accounting/accounting.slice.ts:3109` |
| 7 | POST | `/accounting/budgets` | accounting.manage | `accounting/accounting.slice.ts:3129` |
| 8 | GET | `/accounting/budgets/:id` | accounting.view | `accounting/accounting.slice.ts:3123` |
| 9 | PATCH | `/accounting/budgets/:id` | accounting.manage | `accounting/accounting.slice.ts:3136` |
| 10 | POST | `/accounting/budgets/:id/approve` | accounting.approve_budget | `accounting/accounting.slice.ts:3143` |
| 11 | POST | `/accounting/budgets/:id/close` | accounting.close_budget | `accounting/accounting.slice.ts:3150` |
| 12 | POST | `/accounting/budgets/:id/revise` | accounting.manage | `accounting/accounting.slice.ts:3157` |
| 13 | GET | `/accounting/checks` | accounting.view | `accounting/accounting.slice.ts:2913` |
| 14 | POST | `/accounting/checks` | accounting.manage | `accounting/accounting.slice.ts:2927` |
| 15 | PUT | `/accounting/checks/:id` | accounting.manage | `accounting/accounting.slice.ts:2933` |
| 16 | POST | `/accounting/checks/:id/collect` | accounting.post | `accounting/accounting.slice.ts:2939` |
| 17 | POST | `/accounting/close-year` | accounting.close | `accounting/accounting.slice.ts:3007` |
| 18 | GET | `/accounting/cost-centers` | accounting.view | `accounting/accounting.slice.ts:2777` |
| 19 | POST | `/accounting/cost-centers` | accounting.manage | `accounting/accounting.slice.ts:2783` |
| 20 | PUT | `/accounting/cost-centers/:id` | accounting.manage | `accounting/accounting.slice.ts:2789` |
| 21 | GET | `/accounting/currencies` | accounting.view | `accounting/accounting.slice.ts:2795` |
| 22 | POST | `/accounting/currencies` | accounting.manage | `accounting/accounting.slice.ts:2801` |
| 23 | GET | `/accounting/journals` | accounting.view | `accounting/accounting.slice.ts:2808` |
| 24 | POST | `/accounting/journals` | accounting.manage | `accounting/accounting.slice.ts:2832` |
| 25 | GET | `/accounting/journals/:id` | accounting.view | `accounting/accounting.slice.ts:2826` |
| 26 | POST | `/accounting/journals/:id/post` | accounting.post | `accounting/accounting.slice.ts:2839` |
| 27 | POST | `/accounting/journals/:id/void` | accounting.post | `accounting/accounting.slice.ts:2846` |
| 28 | GET | `/accounting/mappings` | accounting.view | `accounting/accounting.slice.ts:2764` |
| 29 | PUT | `/accounting/mappings/:key` | accounting.manage | `accounting/accounting.slice.ts:2770` |
| 30 | GET | `/accounting/open-invoices` | accounting.view | `accounting/accounting.slice.ts:2870` |
| 31 | GET | `/accounting/periods` | accounting.view | `accounting/accounting.slice.ts:2946` |
| 32 | POST | `/accounting/periods` | accounting.manage | `accounting/accounting.slice.ts:2952` |
| 33 | POST | `/accounting/periods/:id/close-month` | accounting.close | `accounting/accounting.slice.ts:2979` |
| 34 | GET | `/accounting/periods/:id/close-report` | accounting.view | `accounting/accounting.slice.ts:3000` |
| 35 | POST | `/accounting/periods/:id/file` | accounting.close | `accounting/accounting.slice.ts:2986` |
| 36 | POST | `/accounting/periods/:id/manual-lock` | periods.admin | `accounting/accounting.slice.ts:2958` |
| 37 | POST | `/accounting/periods/:id/manual-unlock` | periods.admin | `accounting/accounting.slice.ts:2965` |
| 38 | POST | `/accounting/periods/:id/preclose-check` | accounting.close | `accounting/accounting.slice.ts:2972` |
| 39 | POST | `/accounting/periods/:id/reverse-close` | accounting.close | `accounting/accounting.slice.ts:2993` |
| 40 | GET | `/accounting/recurring` | accounting.view | `accounting/accounting.slice.ts:3015` |
| 41 | POST | `/accounting/recurring` | accounting.manage | `accounting/accounting.slice.ts:3021` |
| 42 | DELETE | `/accounting/recurring/:id` | accounting.manage | `accounting/accounting.slice.ts:3027` |
| 43 | POST | `/accounting/recurring/run` | accounting.post | `accounting/accounting.slice.ts:3033` |
| 44 | GET | `/accounting/reports/balance-sheet` | accounting.view | `accounting/accounting.slice.ts:3060` |
| 45 | GET | `/accounting/reports/budget-alerts` | accounting.view | `accounting/accounting.slice.ts:3201` |
| 46 | GET | `/accounting/reports/budget-vs-actual` | accounting.view | `accounting/accounting.slice.ts:3164` |
| 47 | GET | `/accounting/reports/cost-centers` | accounting.view | `accounting/accounting.slice.ts:3098` |
| 48 | GET | `/accounting/reports/general-ledger` | accounting.view | `accounting/accounting.slice.ts:3066` |
| 49 | GET | `/accounting/reports/profit-loss` | accounting.view | `accounting/accounting.slice.ts:3050` |
| 50 | GET | `/accounting/reports/reconciliation` | accounting.view | `accounting/accounting.slice.ts:3089` |
| 51 | GET | `/accounting/reports/tax-summary` | accounting.view | `accounting/accounting.slice.ts:3079` |
| 52 | GET | `/accounting/reports/trial-balance` | accounting.view | `accounting/accounting.slice.ts:3040` |
| 53 | GET | `/accounting/vouchers` | accounting.view | `accounting/accounting.slice.ts:2854` |
| 54 | POST | `/accounting/vouchers` | accounting.manage | `accounting/accounting.slice.ts:2890` |
| 55 | GET | `/accounting/vouchers/:id/allocations` | accounting.view | `accounting/accounting.slice.ts:2884` |
| 56 | POST | `/accounting/vouchers/:id/cancel` | accounting.post | `accounting/accounting.slice.ts:2905` |
| 57 | GET | `/accounting/assets` | — | `fixed-assets/fixed-assets.slice.ts:506` |
| 58 | POST | `/accounting/assets` | — | `fixed-assets/fixed-assets.slice.ts:536` |
| 59 | GET | `/accounting/assets/:id` | — | `fixed-assets/fixed-assets.slice.ts:530` |
| 60 | PUT | `/accounting/assets/:id` | — | `fixed-assets/fixed-assets.slice.ts:543` |
| 61 | POST | `/accounting/assets/:id/dispose` | — | `fixed-assets/fixed-assets.slice.ts:557` |
| 62 | POST | `/accounting/assets/:id/reverse-disposal` | — | `fixed-assets/fixed-assets.slice.ts:564` |
| 63 | GET | `/accounting/assets/depreciation/preview` | — | `fixed-assets/fixed-assets.slice.ts:524` |
| 64 | GET | `/accounting/assets/report/schedule` | — | `fixed-assets/fixed-assets.slice.ts:512` |
| 65 | GET | `/accounting/assets/report/summary` | — | `fixed-assets/fixed-assets.slice.ts:518` |
| 66 | POST | `/accounting/assets/run-depreciation` | — | `fixed-assets/fixed-assets.slice.ts:550` |
| 67 | GET | `/accounting/bank-expense-rules` | — | `bank-expenses/bank-expenses.slice.ts:484` |
| 68 | POST | `/accounting/bank-expense-rules` | — | `bank-expenses/bank-expenses.slice.ts:502` |
| 69 | DELETE | `/accounting/bank-expense-rules/:id` | — | `bank-expenses/bank-expenses.slice.ts:544` |
| 70 | PUT | `/accounting/bank-expense-rules/:id` | — | `bank-expenses/bank-expenses.slice.ts:509` |
| 71 | POST | `/accounting/bank-expense-rules/:id/activate` | — | `bank-expenses/bank-expenses.slice.ts:516` |
| 72 | POST | `/accounting/bank-expense-rules/:id/deactivate` | — | `bank-expenses/bank-expenses.slice.ts:523` |
| 73 | GET | `/accounting/bank-expense-rules/:id/preview` | — | `bank-expenses/bank-expenses.slice.ts:496` |
| 74 | POST | `/accounting/bank-expense-rules/:id/resume` | — | `bank-expenses/bank-expenses.slice.ts:537` |
| 75 | POST | `/accounting/bank-expense-rules/:id/suspend` | — | `bank-expenses/bank-expenses.slice.ts:530` |
| 76 | POST | `/accounting/bank-expense-rules/run` | — | `bank-expenses/bank-expenses.slice.ts:551` |
| 77 | GET | `/accounting/bank-expense-rules/runs` | — | `bank-expenses/bank-expenses.slice.ts:490` |
| 78 | POST | `/accounting/bank-expense-rules/runs/:id/reverse` | — | `bank-expenses/bank-expenses.slice.ts:558` |
| 79 | GET | `/admin/attachment-policies` | admin.manage_attachments | `admin/admin.slice.ts:462` |
| 80 | PUT | `/admin/attachment-policies/:entityType` | admin.manage_attachments | `admin/admin.slice.ts:468` |
| 81 | GET | `/admin/audit` | أي: settings.manage/users.manage | `admin/admin.slice.ts:480` |
| 82 | GET | `/admin/branches` | users.manage | `admin/admin.slice.ts:364` |
| 83 | POST | `/admin/branches` | users.manage | `admin/admin.slice.ts:370` |
| 84 | PUT | `/admin/branches/:id` | users.manage | `admin/admin.slice.ts:376` |
| 85 | GET | `/admin/permissions` | users.manage | `admin/admin.slice.ts:431` |
| 86 | GET | `/admin/restrictions/options` | users.manage | `admin/admin.slice.ts:406` |
| 87 | GET | `/admin/roles` | users.manage | `admin/admin.slice.ts:425` |
| 88 | PUT | `/admin/roles/:id/permissions` | users.manage | `admin/admin.slice.ts:437` |
| 89 | GET | `/admin/settings` | settings.manage | `admin/admin.slice.ts:443` |
| 90 | PUT | `/admin/settings` | settings.manage | `admin/admin.slice.ts:449` |
| 91 | GET | `/admin/support-info` | settings.manage | `admin/admin.slice.ts:456` |
| 92 | GET | `/admin/users` | users.manage | `admin/admin.slice.ts:382` |
| 93 | POST | `/admin/users` | users.manage | `admin/admin.slice.ts:388` |
| 94 | PUT | `/admin/users/:id` | users.manage | `admin/admin.slice.ts:394` |
| 95 | PUT | `/admin/users/:id/branches` | users.manage | `admin/admin.slice.ts:400` |
| 96 | GET | `/admin/users/:id/restrictions` | users.manage | `admin/admin.slice.ts:412` |
| 97 | PUT | `/admin/users/:id/restrictions` | users.manage | `admin/admin.slice.ts:418` |
| 98 | GET | `/admin/backup` | users.manage | `backup/backup.slice.ts:433` |
| 99 | POST | `/admin/backup/restore` | users.manage | `backup/backup.slice.ts:440` |
| 100 | POST | `/admin/jobs/release-expired-reservations` | sales.manage | `sales/documents.slice.ts:900` |
| 101 | POST | `/admin/restore` | admin.restore_backup | `backup/backup.slice.ts:452` |
| 102 | GET | `/attachments` | attachments.view | `attachments/attachments.slice.ts:212` |
| 103 | POST | `/attachments` | attachments.manage | `attachments/attachments.slice.ts:232` |
| 104 | DELETE | `/attachments/:id` | attachments.manage | `attachments/attachments.slice.ts:239` |
| 105 | GET | `/attachments/:id` | attachments.view | `attachments/attachments.slice.ts:226` |
| 106 | GET | `/attachments/limits` | attachments.view | `attachments/attachments.slice.ts:206` |
| 107 | POST | `/auth/change-password` | — | `auth/auth.slice.ts:523` |
| 108 | POST | `/auth/login` | عام | `auth/auth.slice.ts:496` |
| 109 | GET | `/auth/me` | — | `auth/auth.slice.ts:531` |
| 110 | POST | `/auth/refresh` | عام | `auth/auth.slice.ts:512` |
| 111 | POST | `/auth/register` | عام | `auth/auth.slice.ts:506` |
| 112 | GET | `/branch-transfers` | transfer.interbranch.view | `inventory/branch-transfer.slice.ts:734` |
| 113 | POST | `/branch-transfers` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:751` |
| 114 | DELETE | `/branch-transfers/:id` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:803` |
| 115 | GET | `/branch-transfers/:id` | transfer.interbranch.view | `inventory/branch-transfer.slice.ts:745` |
| 116 | PUT | `/branch-transfers/:id` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:757` |
| 117 | POST | `/branch-transfers/:id/approve` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:782` |
| 118 | POST | `/branch-transfers/:id/cancel` | transfer.interbranch.cancel | `inventory/branch-transfer.slice.ts:796` |
| 119 | POST | `/branch-transfers/:id/lines` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:763` |
| 120 | DELETE | `/branch-transfers/:id/lines/:lineId` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:776` |
| 121 | PUT | `/branch-transfers/:id/lines/:lineId` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:769` |
| 122 | POST | `/branch-transfers/:id/receive` | transfer.interbranch.manage | `inventory/branch-transfer.slice.ts:789` |
| 123 | GET | `/catalog/banks` | — | `catalog/catalog.slice.ts:356` |
| 124 | POST | `/catalog/banks` | cash.manage | `catalog/catalog.slice.ts:360` |
| 125 | DELETE | `/catalog/banks/:id` | cash.manage | `catalog/catalog.slice.ts:368` |
| 126 | PUT | `/catalog/banks/:id` | cash.manage | `catalog/catalog.slice.ts:364` |
| 127 | GET | `/catalog/branches` | — | `catalog/catalog.slice.ts:311` |
| 128 | GET | `/catalog/categories` | — | `catalog/catalog.slice.ts:325` |
| 129 | POST | `/catalog/categories` | categories.manage | `catalog/catalog.slice.ts:332` |
| 130 | DELETE | `/catalog/categories/:id` | categories.manage | `catalog/catalog.slice.ts:348` |
| 131 | PUT | `/catalog/categories/:id` | categories.manage | `catalog/catalog.slice.ts:336` |
| 132 | GET | `/catalog/categories/tree` | — | `catalog/catalog.slice.ts:328` |
| 133 | GET | `/catalog/colors` | — | `catalog/catalog.slice.ts:372` |
| 134 | POST | `/catalog/colors` | settings.manage | `catalog/catalog.slice.ts:376` |
| 135 | DELETE | `/catalog/colors/:id` | settings.manage | `catalog/catalog.slice.ts:384` |
| 136 | PUT | `/catalog/colors/:id` | settings.manage | `catalog/catalog.slice.ts:380` |
| 137 | GET | `/catalog/governorates` | — | `catalog/catalog.slice.ts:404` |
| 138 | POST | `/catalog/governorates` | settings.manage | `catalog/catalog.slice.ts:410` |
| 139 | DELETE | `/catalog/governorates/:id` | settings.manage | `catalog/catalog.slice.ts:418` |
| 140 | PUT | `/catalog/governorates/:id` | settings.manage | `catalog/catalog.slice.ts:414` |
| 141 | GET | `/catalog/sizes` | — | `catalog/catalog.slice.ts:388` |
| 142 | POST | `/catalog/sizes` | settings.manage | `catalog/catalog.slice.ts:392` |
| 143 | DELETE | `/catalog/sizes/:id` | settings.manage | `catalog/catalog.slice.ts:400` |
| 144 | PUT | `/catalog/sizes/:id` | settings.manage | `catalog/catalog.slice.ts:396` |
| 145 | GET | `/catalog/units` | — | `catalog/catalog.slice.ts:322` |
| 146 | POST | `/catalog/units` | units.manage | `catalog/catalog.slice.ts:340` |
| 147 | DELETE | `/catalog/units/:id` | units.manage | `catalog/catalog.slice.ts:352` |
| 148 | GET | `/catalog/warehouses` | — | `catalog/catalog.slice.ts:314` |
| 149 | POST | `/catalog/warehouses` | warehouses.manage | `catalog/catalog.slice.ts:344` |
| 150 | GET | `/checks` | أي: accounting.view/cash.view | `checks/checks.slice.ts:292` |
| 151 | POST | `/checks` | accounting.manage | `checks/checks.slice.ts:310` |
| 152 | PUT | `/checks/:id/status` | accounting.manage | `checks/checks.slice.ts:314` |
| 153 | GET | `/checks/report` | أي: accounting.view/cash.view | `checks/checks.slice.ts:302` |
| 154 | GET | `/checks/summary` | أي: accounting.view/cash.view | `checks/checks.slice.ts:298` |
| 155 | DELETE | `/crm/activities/:id` | crm.manage | `crm/crm.slice.ts:335` |
| 156 | PUT | `/crm/activities/:id/done` | crm.manage | `crm/crm.slice.ts:334` |
| 157 | GET | `/crm/leads` | crm.view | `crm/crm.slice.ts:315` |
| 158 | POST | `/crm/leads` | crm.manage | `crm/crm.slice.ts:328` |
| 159 | DELETE | `/crm/leads/:id` | crm.manage | `crm/crm.slice.ts:330` |
| 160 | GET | `/crm/leads/:id` | crm.view | `crm/crm.slice.ts:327` |
| 161 | PUT | `/crm/leads/:id` | crm.manage | `crm/crm.slice.ts:329` |
| 162 | POST | `/crm/leads/:id/activities` | crm.manage | `crm/crm.slice.ts:333` |
| 163 | POST | `/crm/leads/:id/convert` | crm.manage | `crm/crm.slice.ts:331` |
| 164 | GET | `/crm/sources` | crm.view | `crm/crm.slice.ts:310` |
| 165 | POST | `/crm/sources` | crm.manage | `crm/crm.slice.ts:311` |
| 166 | DELETE | `/crm/sources/:id` | crm.manage | `crm/crm.slice.ts:313` |
| 167 | PUT | `/crm/sources/:id` | crm.manage | `crm/crm.slice.ts:312` |
| 168 | GET | `/crm/summary` | crm.view | `crm/crm.slice.ts:308` |
| 169 | GET | `/crm/tickets` | crm.view | `crm/crm.slice.ts:337` |
| 170 | POST | `/crm/tickets` | crm.manage | `crm/crm.slice.ts:338` |
| 171 | PUT | `/crm/tickets/:id` | crm.manage | `crm/crm.slice.ts:339` |
| 172 | GET | `/customer-classifications` | parties.view | `parties/customer-group.slice.ts:111` |
| 173 | POST | `/customer-classifications` | parties.manage | `parties/customer-group.slice.ts:113` |
| 174 | DELETE | `/customer-classifications/:id` | parties.manage | `parties/customer-group.slice.ts:117` |
| 175 | PUT | `/customer-classifications/:id` | parties.manage | `parties/customer-group.slice.ts:115` |
| 176 | GET | `/customer-groups` | parties.view | `parties/customer-group.slice.ts:98` |
| 177 | POST | `/customer-groups` | parties.manage | `parties/customer-group.slice.ts:100` |
| 178 | DELETE | `/customer-groups/:id` | parties.manage | `parties/customer-group.slice.ts:104` |
| 179 | PUT | `/customer-groups/:id` | parties.manage | `parties/customer-group.slice.ts:102` |
| 180 | GET | `/eta/config` | settings.manage | `eta/eta.slice.ts:333` |
| 181 | PUT | `/eta/config` | settings.manage | `eta/eta.slice.ts:339` |
| 182 | GET | `/eta/invoices` | sales.view | `eta/eta.slice.ts:345` |
| 183 | GET | `/eta/invoices/:invoiceId` | sales.view | `eta/eta.slice.ts:351` |
| 184 | POST | `/eta/invoices/:invoiceId/generate` | sales.manage | `eta/eta.slice.ts:357` |
| 185 | POST | `/eta/invoices/:invoiceId/submit` | sales.manage | `eta/eta.slice.ts:363` |
| 186 | GET | `/eta/status` | settings.manage | `eta/eta.slice.ts:327` |
| 187 | GET | `/events/inventory` | أي: dashboard.view/pos.operate | `events/events.slice.ts:15` |
| 188 | GET | `/hr/advances` | hr.view | `hr/hr.slice.ts:1791` |
| 189 | POST | `/hr/advances` | hr.manage | `hr/hr.slice.ts:1795` |
| 190 | DELETE | `/hr/advances/:id` | hr.manage | `hr/hr.slice.ts:1799` |
| 191 | POST | `/hr/advances/:id/pay` | hr.manage | `hr/hr.slice.ts:1797` |
| 192 | GET | `/hr/attendance` | hr.view | `hr/hr.slice.ts:1736` |
| 193 | POST | `/hr/attendance` | hr.manage | `hr/hr.slice.ts:1740` |
| 194 | POST | `/hr/attendance/import` | hr.manage | `hr/hr.slice.ts:1742` |
| 195 | POST | `/hr/attendance/punch` | hr.manage | `hr/hr.slice.ts:1746` |
| 196 | GET | `/hr/components` | hr.view | `hr/hr.slice.ts:1727` |
| 197 | POST | `/hr/components` | hr.manage | `hr/hr.slice.ts:1729` |
| 198 | DELETE | `/hr/components/:id` | hr.manage | `hr/hr.slice.ts:1733` |
| 199 | PUT | `/hr/components/:id` | hr.manage | `hr/hr.slice.ts:1731` |
| 200 | GET | `/hr/departments` | hr.view | `hr/hr.slice.ts:1705` |
| 201 | POST | `/hr/departments` | hr.manage | `hr/hr.slice.ts:1707` |
| 202 | DELETE | `/hr/departments/:id` | hr.manage | `hr/hr.slice.ts:1711` |
| 203 | PUT | `/hr/departments/:id` | hr.manage | `hr/hr.slice.ts:1709` |
| 204 | GET | `/hr/early-permissions` | hr.view | `hr/hr.slice.ts:1758` |
| 205 | POST | `/hr/early-permissions` | hr.manage | `hr/hr.slice.ts:1762` |
| 206 | DELETE | `/hr/early-permissions/:id` | hr.manage | `hr/hr.slice.ts:1766` |
| 207 | PUT | `/hr/early-permissions/:id/status` | hr.manage | `hr/hr.slice.ts:1764` |
| 208 | GET | `/hr/employees` | hr.view | `hr/hr.slice.ts:1714` |
| 209 | POST | `/hr/employees` | hr.manage | `hr/hr.slice.ts:1718` |
| 210 | GET | `/hr/employees/:id` | hr.view | `hr/hr.slice.ts:1716` |
| 211 | PUT | `/hr/employees/:id` | hr.manage | `hr/hr.slice.ts:1720` |
| 212 | GET | `/hr/employees/:id/components` | hr.view | `hr/hr.slice.ts:1722` |
| 213 | PUT | `/hr/employees/:id/components` | hr.manage | `hr/hr.slice.ts:1724` |
| 214 | GET | `/hr/latency-tiers` | hr.view | `hr/hr.slice.ts:1749` |
| 215 | POST | `/hr/latency-tiers` | hr.manage | `hr/hr.slice.ts:1751` |
| 216 | DELETE | `/hr/latency-tiers/:id` | hr.manage | `hr/hr.slice.ts:1755` |
| 217 | PUT | `/hr/latency-tiers/:id` | hr.manage | `hr/hr.slice.ts:1753` |
| 218 | GET | `/hr/leaves` | hr.view | `hr/hr.slice.ts:1782` |
| 219 | POST | `/hr/leaves` | hr.manage | `hr/hr.slice.ts:1786` |
| 220 | PUT | `/hr/leaves/:id/status` | hr.manage | `hr/hr.slice.ts:1788` |
| 221 | POST | `/hr/payroll/generate` | hr.manage | `hr/hr.slice.ts:1810` |
| 222 | POST | `/hr/payroll/pay` | hr.manage | `hr/hr.slice.ts:1812` |
| 223 | GET | `/hr/reports/attendance` | hr.view | `hr/hr.slice.ts:1769` |
| 224 | GET | `/hr/reports/attendance-summary` | hr.view | `hr/hr.slice.ts:1819` |
| 225 | GET | `/hr/reports/leaves-absence` | hr.view | `hr/hr.slice.ts:1777` |
| 226 | GET | `/hr/reports/overtime` | hr.view | `hr/hr.slice.ts:1773` |
| 227 | GET | `/hr/reports/payroll-summary` | hr.view | `hr/hr.slice.ts:1817` |
| 228 | GET | `/hr/salaries` | hr.view | `hr/hr.slice.ts:1802` |
| 229 | GET | `/hr/salaries/:id/payslip` | hr.view | `hr/hr.slice.ts:1806` |
| 230 | PUT | `/hr/salaries/:id/status` | hr.manage | `hr/hr.slice.ts:1814` |
| 231 | POST | `/hr/salary` | hr.manage | `hr/hr.slice.ts:1808` |
| 232 | GET | `/installments/due` | parties.ledger | `installments/installments.slice.ts:261` |
| 233 | GET | `/installments/plans` | أي: parties.ledger/sales.view | `installments/installments.slice.ts:255` |
| 234 | POST | `/installments/plans` | أي: sales.manage/parties.manage | `installments/installments.slice.ts:273` |
| 235 | GET | `/installments/plans/:id` | parties.ledger | `installments/installments.slice.ts:267` |
| 236 | POST | `/installments/schedule/:id/pay` | أي: cash.manage/parties.ledger | `installments/installments.slice.ts:279` |
| 237 | GET | `/inventory/balances` | stock.view | `inventory/inventory.slice.ts:380` |
| 238 | GET | `/inventory/expiry-alerts` | stock.view | `inventory/inventory.slice.ts:444` |
| 239 | GET | `/inventory/movements` | stock.view | `inventory/inventory.slice.ts:396` |
| 240 | GET | `/inventory/nrv-status` | stock.view | `inventory/inventory.slice.ts:433` |
| 241 | POST | `/inventory/nrv-test` | stock.manage | `inventory/inventory.slice.ts:437` |
| 242 | GET | `/inventory/operations` | stock.view | `inventory/inventory.slice.ts:421` |
| 243 | POST | `/inventory/operations` | stock.manage | `inventory/inventory.slice.ts:413` |
| 244 | GET | `/inventory/reorder-alerts` | stock.view | `inventory/inventory.slice.ts:427` |
| 245 | GET | `/inventory/serial-search` | stock.view | `inventory/inventory.slice.ts:390` |
| 246 | GET | `/items` | items.view | `catalog/items.slice.ts:651` |
| 247 | POST | `/items` | items.manage | `catalog/items.slice.ts:721` |
| 248 | DELETE | `/items/:id` | items.manage | `catalog/items.slice.ts:733` |
| 249 | GET | `/items/:id` | — | `catalog/items.slice.ts:677` |
| 250 | GET | `/items/:id` | — | `catalog/items.slice.ts:684` |
| 251 | GET | `/items/:id` | — | `catalog/items.slice.ts:691` |
| 252 | GET | `/items/:id` | items.view | `catalog/items.slice.ts:715` |
| 253 | PUT | `/items/:id` | items.manage | `catalog/items.slice.ts:727` |
| 254 | GET | `/items/:id/components` | items.manage | `catalog/items.slice.ts:739` |
| 255 | PUT | `/items/:id/components` | items.manage | `catalog/items.slice.ts:745` |
| 256 | POST | `/items/:id/units` | items.manage | `catalog/items.slice.ts:752` |
| 257 | GET | `/items/assembly-availability` | items.view | `catalog/items.slice.ts:686` |
| 258 | POST | `/items/bulk-price` | items.manage | `catalog/items.slice.ts:708` |
| 259 | GET | `/items/grouped` | items.view | `catalog/items.slice.ts:679` |
| 260 | POST | `/items/import` | items.manage | `catalog/items.slice.ts:700` |
| 261 | GET | `/items/import/template` | items.manage | `catalog/items.slice.ts:693` |
| 262 | GET | `/items/lookup` | items.view | `catalog/items.slice.ts:672` |
| 263 | GET | `/maintenance/engineers` | maintenance.view | `maintenance/maintenance.slice.ts:1023` |
| 264 | GET | `/maintenance/fault-categories` | maintenance.view | `maintenance/maintenance.slice.ts:975` |
| 265 | POST | `/maintenance/fault-categories` | maintenance.manage | `maintenance/maintenance.slice.ts:981` |
| 266 | DELETE | `/maintenance/fault-categories/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:993` |
| 267 | PUT | `/maintenance/fault-categories/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:987` |
| 268 | GET | `/maintenance/fault-subcategories` | maintenance.view | `maintenance/maintenance.slice.ts:999` |
| 269 | POST | `/maintenance/fault-subcategories` | maintenance.manage | `maintenance/maintenance.slice.ts:1005` |
| 270 | DELETE | `/maintenance/fault-subcategories/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:1017` |
| 271 | PUT | `/maintenance/fault-subcategories/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:1011` |
| 272 | GET | `/maintenance/models` | maintenance.view | `maintenance/maintenance.slice.ts:951` |
| 273 | POST | `/maintenance/models` | maintenance.manage | `maintenance/maintenance.slice.ts:957` |
| 274 | DELETE | `/maintenance/models/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:969` |
| 275 | PUT | `/maintenance/models/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:963` |
| 276 | GET | `/maintenance/products` | maintenance.view | `maintenance/maintenance.slice.ts:927` |
| 277 | POST | `/maintenance/products` | maintenance.manage | `maintenance/maintenance.slice.ts:933` |
| 278 | DELETE | `/maintenance/products/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:945` |
| 279 | PUT | `/maintenance/products/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:939` |
| 280 | GET | `/maintenance/reports/services` | maintenance.view | `maintenance/maintenance.slice.ts:1106` |
| 281 | GET | `/maintenance/reports/warranty` | maintenance.view | `maintenance/maintenance.slice.ts:1123` |
| 282 | GET | `/maintenance/tickets` | maintenance.view | `maintenance/maintenance.slice.ts:1030` |
| 283 | POST | `/maintenance/tickets` | maintenance.manage | `maintenance/maintenance.slice.ts:1056` |
| 284 | DELETE | `/maintenance/tickets/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:1070` |
| 285 | GET | `/maintenance/tickets/:id` | maintenance.view | `maintenance/maintenance.slice.ts:1050` |
| 286 | PUT | `/maintenance/tickets/:id` | maintenance.manage | `maintenance/maintenance.slice.ts:1063` |
| 287 | POST | `/maintenance/tickets/:id/deliver` | maintenance.manage | `maintenance/maintenance.slice.ts:1082` |
| 288 | POST | `/maintenance/tickets/:id/inspect` | maintenance.manage | `maintenance/maintenance.slice.ts:1076` |
| 289 | POST | `/maintenance/tickets/:id/print-receipt` | maintenance.manage | `maintenance/maintenance.slice.ts:1088` |
| 290 | GET | `/orders` | sales.view | `sales/documents.slice.ts:832` |
| 291 | POST | `/orders` | sales.manage | `sales/documents.slice.ts:858` |
| 292 | GET | `/orders/:id` | sales.view | `sales/documents.slice.ts:852` |
| 293 | PUT | `/orders/:id` | sales.manage | `sales/documents.slice.ts:864` |
| 294 | POST | `/orders/:id/convert` | sales.manage | `sales/documents.slice.ts:878` |
| 295 | POST | `/orders/:id/release-reservation` | sales.manage | `sales/documents.slice.ts:886` |
| 296 | POST | `/orders/:id/status` | sales.manage | `sales/documents.slice.ts:871` |
| 297 | GET | `/parties` | parties.view | `parties/parties.slice.ts:463` |
| 298 | POST | `/parties` | parties.manage | `parties/parties.slice.ts:486` |
| 299 | DELETE | `/parties/:id` | parties.manage | `parties/parties.slice.ts:498` |
| 300 | GET | `/parties/:id` | — | `parties/parties.slice.ts:435` |
| 301 | GET | `/parties/:id` | parties.view | `parties/parties.slice.ts:474` |
| 302 | PUT | `/parties/:id` | parties.manage | `parties/parties.slice.ts:492` |
| 303 | GET | `/parties/:id/statement` | parties.ledger | `parties/parties.slice.ts:480` |
| 304 | POST | `/parties/import` | parties.manage | `parties/parties.slice.ts:443` |
| 305 | GET | `/parties/import/template` | parties.manage | `parties/parties.slice.ts:437` |
| 306 | GET | `/parties/opening-balances` | parties.view | `parties/parties.slice.ts:450` |
| 307 | POST | `/parties/opening-balances` | parties.manage | `parties/parties.slice.ts:456` |
| 308 | POST | `/platform/account/password` | — | `platform/platform.slice.ts:327` |
| 309 | GET | `/platform/audit` | — | `platform/platform.slice.ts:322` |
| 310 | GET | `/platform/tenants` | — | `platform/platform.slice.ts:287` |
| 311 | DELETE | `/platform/tenants/:id` | — | `platform/platform.slice.ts:312` |
| 312 | PATCH | `/platform/tenants/:id/activation` | — | `platform/platform.slice.ts:302` |
| 313 | PATCH | `/platform/tenants/:id/billing` | — | `platform/platform.slice.ts:292` |
| 314 | GET | `/pos/halls` | pos.operate | `sales/pos.slice.ts:847` |
| 315 | POST | `/pos/halls` | items.manage | `sales/pos.slice.ts:853` |
| 316 | DELETE | `/pos/halls/:id` | items.manage | `sales/pos.slice.ts:859` |
| 317 | GET | `/pos/held` | pos.operate | `sales/pos.slice.ts:828` |
| 318 | POST | `/pos/held` | pos.operate | `sales/pos.slice.ts:834` |
| 319 | DELETE | `/pos/held/:id` | pos.operate | `sales/pos.slice.ts:840` |
| 320 | GET | `/pos/kitchen` | pos.operate | `sales/pos.slice.ts:990` |
| 321 | GET | `/pos/modifiers` | items.view | `sales/pos.slice.ts:904` |
| 322 | POST | `/pos/modifiers` | items.manage | `sales/pos.slice.ts:910` |
| 323 | DELETE | `/pos/modifiers/:id` | items.manage | `sales/pos.slice.ts:916` |
| 324 | GET | `/pos/note-templates` | pos.operate | `sales/pos.slice.ts:866` |
| 325 | POST | `/pos/note-templates` | items.manage | `sales/pos.slice.ts:872` |
| 326 | DELETE | `/pos/note-templates/:id` | items.manage | `sales/pos.slice.ts:878` |
| 327 | GET | `/pos/settings` | pos.operate | `sales/pos.slice.ts:997` |
| 328 | PUT | `/pos/settings` | items.manage | `sales/pos.slice.ts:1003` |
| 329 | GET | `/pos/table-orders` | pos.operate | `sales/pos.slice.ts:923` |
| 330 | POST | `/pos/table-orders` | pos.operate | `sales/pos.slice.ts:943` |
| 331 | GET | `/pos/table-orders/:id` | pos.operate | `sales/pos.slice.ts:937` |
| 332 | POST | `/pos/table-orders/:id/close` | pos.operate | `sales/pos.slice.ts:956` |
| 333 | POST | `/pos/table-orders/:id/kitchen` | pos.operate | `sales/pos.slice.ts:949` |
| 334 | POST | `/pos/table-orders/:id/move` | pos.operate | `sales/pos.slice.ts:977` |
| 335 | POST | `/pos/table-orders/:id/split` | pos.operate | `sales/pos.slice.ts:964` |
| 336 | GET | `/pos/tables` | pos.operate | `sales/pos.slice.ts:885` |
| 337 | POST | `/pos/tables` | items.manage | `sales/pos.slice.ts:891` |
| 338 | DELETE | `/pos/tables/:id` | items.manage | `sales/pos.slice.ts:897` |
| 339 | GET | `/pricing/coupons` | items.view | `pricing/pricing.slice.ts:487` |
| 340 | POST | `/pricing/coupons` | items.manage | `pricing/pricing.slice.ts:493` |
| 341 | DELETE | `/pricing/coupons/:id` | items.manage | `pricing/pricing.slice.ts:499` |
| 342 | GET | `/pricing/gift-offers` | items.view | `pricing/pricing.slice.ts:506` |
| 343 | POST | `/pricing/gift-offers` | items.manage | `pricing/pricing.slice.ts:512` |
| 344 | DELETE | `/pricing/gift-offers/:id` | items.manage | `pricing/pricing.slice.ts:524` |
| 345 | PUT | `/pricing/gift-offers/:id` | items.manage | `pricing/pricing.slice.ts:518` |
| 346 | GET | `/pricing/lists` | items.view | `pricing/pricing.slice.ts:403` |
| 347 | POST | `/pricing/lists` | items.manage | `pricing/pricing.slice.ts:415` |
| 348 | DELETE | `/pricing/lists/:id` | items.manage | `pricing/pricing.slice.ts:427` |
| 349 | GET | `/pricing/lists/:id` | items.view | `pricing/pricing.slice.ts:409` |
| 350 | PUT | `/pricing/lists/:id` | items.manage | `pricing/pricing.slice.ts:421` |
| 351 | GET | `/pricing/lists/:id/items` | items.view | `pricing/pricing.slice.ts:439` |
| 352 | POST | `/pricing/lists/:id/lines` | items.manage | `pricing/pricing.slice.ts:433` |
| 353 | GET | `/pricing/resolve` | items.view | `pricing/pricing.slice.ts:445` |
| 354 | GET | `/pricing/versions` | items.view | `pricing/pricing.slice.ts:474` |
| 355 | POST | `/pricing/versions` | items.manage | `pricing/pricing.slice.ts:462` |
| 356 | GET | `/pricing/versions/:id` | items.view | `pricing/pricing.slice.ts:480` |
| 357 | POST | `/pricing/versions/:id/approve` | items.manage | `pricing/pricing.slice.ts:468` |
| 358 | GET | `/print-agents` | pos.operate | `print-agents/print-agents.slice.ts:207` |
| 359 | GET | `/print-agents/:id` | pos.operate | `print-agents/print-agents.slice.ts:211` |
| 360 | POST | `/print-agents/:id/heartbeat` | عام | `print-agents/print-agents.slice.ts:188` |
| 361 | POST | `/print-agents/jobs` | pos.operate | `print-agents/print-agents.slice.ts:215` |
| 362 | GET | `/print-agents/jobs/:id` | pos.operate | `print-agents/print-agents.slice.ts:219` |
| 363 | PATCH | `/print-agents/jobs/:id` | عام | `print-agents/print-agents.slice.ts:200` |
| 364 | GET | `/print-agents/jobs/pending` | عام | `print-agents/print-agents.slice.ts:194` |
| 365 | POST | `/print-agents/register` | عام | `print-agents/print-agents.slice.ts:182` |
| 366 | GET | `/purchases/invoices` | أي: purchases.view | `sales/sales.slice.ts:2432` |
| 367 | POST | `/purchases/invoices` | أي: purchases.manage | `sales/sales.slice.ts:2465` |
| 368 | GET | `/purchases/invoices/:id` | أي: purchases.view | `sales/sales.slice.ts:2455` |
| 369 | POST | `/purchases/invoices/:id/cancel` | أي: purchases.manage | `sales/sales.slice.ts:2484` |
| 370 | POST | `/purchases/invoices/:id/exception` | purchases.approve_exception | `purchases/purchase-match.slice.ts:368` |
| 371 | GET | `/purchases/invoices/:id/match` | purchases.view | `purchases/purchase-match.slice.ts:360` |
| 372 | GET | `/purchases/reports/grn-variance` | purchases.view | `purchases/purchase-match.slice.ts:397` |
| 373 | GET | `/purchases/reports/grni-aging` | purchases.view | `purchases/purchase-match.slice.ts:381` |
| 374 | GET | `/purchases/suppliers/:id/statement` | purchases.view | `purchases/supplier-statement.slice.ts:337` |
| 375 | GET | `/purchases/claims` | purchases.manage | `purchases/supplier-claims.slice.ts:247` |
| 376 | POST | `/purchases/claims` | purchases.approve_payment | `purchases/supplier-claims.slice.ts:253` |
| 377 | GET | `/purchases/claims/:id` | purchases.manage | `purchases/supplier-claims.slice.ts:250` |
| 378 | POST | `/purchases/claims/:id/cancel` | purchases.approve_payment | `purchases/supplier-claims.slice.ts:269` |
| 379 | POST | `/purchases/claims/:id/settle` | purchases.approve_payment | `purchases/supplier-claims.slice.ts:262` |
| 380 | GET | `/purchases/credit-notes` | purchases.approve_payment | `purchases/supplier-credit-notes.slice.ts:162` |
| 381 | POST | `/purchases/credit-notes` | purchases.approve_payment | `purchases/supplier-credit-notes.slice.ts:170` |
| 382 | GET | `/purchases/credit-notes/:id` | purchases.approve_payment | `purchases/supplier-credit-notes.slice.ts:166` |
| 383 | POST | `/purchases/credit-notes/:id/cancel` | purchases.approve_payment | `purchases/supplier-credit-notes.slice.ts:180` |
| 384 | GET | `/purchases/landed-costs` | purchases.view | `purchases/landed-cost.slice.ts:419` |
| 385 | POST | `/purchases/landed-costs` | purchases.manage | `purchases/landed-cost.slice.ts:423` |
| 386 | GET | `/purchases/landed-costs/:id` | purchases.view | `purchases/landed-cost.slice.ts:421` |
| 387 | POST | `/purchases/landed-costs/:id/cancel` | purchases.manage | `purchases/landed-cost.slice.ts:427` |
| 388 | GET | `/purchases/receipts` | purchases.view | `purchases/purchase-receipt.slice.ts:470` |
| 389 | POST | `/purchases/receipts` | purchases.receive | `purchases/purchase-receipt.slice.ts:492` |
| 390 | GET | `/purchases/receipts/:id` | purchases.view | `purchases/purchase-receipt.slice.ts:486` |
| 391 | POST | `/purchases/receipts/:id/reverse` | purchases.receive | `purchases/purchase-receipt.slice.ts:507` |
| 392 | GET | `/purchases/supplier-advances` | purchases.view | `purchases/supplier-advances.slice.ts:318` |
| 393 | POST | `/purchases/supplier-advances` | purchases.manage | `purchases/supplier-advances.slice.ts:322` |
| 394 | GET | `/purchases/supplier-advances/:id` | purchases.view | `purchases/supplier-advances.slice.ts:320` |
| 395 | POST | `/purchases/supplier-advances/:id/applications/:appId/reverse` | purchases.manage | `purchases/supplier-advances.slice.ts:331` |
| 396 | POST | `/purchases/supplier-advances/:id/apply` | purchases.manage | `purchases/supplier-advances.slice.ts:326` |
| 397 | POST | `/purchases/supplier-advances/:id/cancel` | purchases.manage | `purchases/supplier-advances.slice.ts:336` |
| 398 | GET | `/quotations` | sales.view | `sales/documents.slice.ts:776` |
| 399 | POST | `/quotations` | sales.manage | `sales/documents.slice.ts:800` |
| 400 | GET | `/quotations/:id` | sales.view | `sales/documents.slice.ts:794` |
| 401 | PUT | `/quotations/:id` | sales.manage | `sales/documents.slice.ts:806` |
| 402 | POST | `/quotations/:id/convert` | sales.manage | `sales/documents.slice.ts:819` |
| 403 | POST | `/quotations/:id/status` | sales.manage | `sales/documents.slice.ts:813` |
| 404 | GET | `/reminders` | dashboard.view | `reminders/reminders.slice.ts:74` |
| 405 | POST | `/reminders` | settings.manage | `reminders/reminders.slice.ts:80` |
| 406 | DELETE | `/reminders/:id` | settings.manage | `reminders/reminders.slice.ts:86` |
| 407 | PUT | `/reminders/:id` | settings.manage | `reminders/reminders.slice.ts:82` |
| 408 | PUT | `/reminders/:id/done` | settings.manage | `reminders/reminders.slice.ts:84` |
| 409 | GET | `/reminders/upcoming` | dashboard.view | `reminders/reminders.slice.ts:78` |
| 410 | GET | `/reports/branch-transfers` | أي: reports.view/transfer.interbranch.view | `reports/reports.slice.ts:613` |
| 411 | GET | `/reports/branch-transfers/suspense` | أي: reports.view/transfer.interbranch.view | `reports/reports.slice.ts:619` |
| 412 | GET | `/reports/cash-summary` | أي: reports.view/cash.view | `reports/reports.slice.ts:583` |
| 413 | GET | `/reports/commissions` | reports.view | `reports/reports.slice.ts:607` |
| 414 | GET | `/reports/dashboard` | أي: reports.view/dashboard.view | `reports/reports.slice.ts:553` |
| 415 | GET | `/reports/debt-aging` | أي: reports.view/parties.ledger | `reports/reports.slice.ts:601` |
| 416 | GET | `/reports/party-balances` | أي: reports.view/parties.ledger | `reports/reports.slice.ts:577` |
| 417 | GET | `/reports/pivot/sales` | reports.view | `reports/reports.slice.ts:625` |
| 418 | GET | `/reports/pivot/stock` | reports.view | `reports/reports.slice.ts:631` |
| 419 | GET | `/reports/reorder` | reports.view | `reports/reports.slice.ts:595` |
| 420 | GET | `/reports/sales-by-hour` | reports.view | `reports/reports.slice.ts:589` |
| 421 | GET | `/reports/sales-summary` | reports.view | `reports/reports.slice.ts:559` |
| 422 | GET | `/reports/stock-value` | reports.view | `reports/reports.slice.ts:571` |
| 423 | GET | `/reports/top-items` | reports.view | `reports/reports.slice.ts:565` |
| 424 | GET | `/reports/xlsx` | reports.view | `reports/reports.slice.ts:637` |
| 425 | GET | `/reports/builder/datasets` | reports.view | `reports/report-builder.slice.ts:378` |
| 426 | GET | `/reports/builder/definitions` | reports.view | `reports/report-builder.slice.ts:384` |
| 427 | POST | `/reports/builder/definitions` | reports.view | `reports/report-builder.slice.ts:390` |
| 428 | DELETE | `/reports/builder/definitions/:id` | reports.view | `reports/report-builder.slice.ts:402` |
| 429 | PUT | `/reports/builder/definitions/:id` | reports.view | `reports/report-builder.slice.ts:396` |
| 430 | GET | `/reports/builder/export-xlsx` | reports.view | `reports/report-builder.slice.ts:414` |
| 431 | POST | `/reports/builder/run` | reports.view | `reports/report-builder.slice.ts:408` |
| 432 | POST | `/sales/credit-notes` | أي: sales.manage/pos.operate | `sales/sales.slice.ts:2385` |
| 433 | POST | `/sales/credit-notes/:id/cancel` | أي: sales.manage | `sales/sales.slice.ts:2392` |
| 434 | GET | `/sales/invoices` | أي: sales.view/purchases.view/pos.operate | `sales/sales.slice.ts:2280` |
| 435 | POST | `/sales/invoices` | أي: sales.manage/purchases.manage/pos.operate | `sales/sales.slice.ts:2308` |
| 436 | GET | `/sales/invoices/:id` | أي: sales.view/purchases.view/pos.operate | `sales/sales.slice.ts:2302` |
| 437 | PUT | `/sales/invoices/:id` | أي: sales.manage/purchases.manage | `sales/sales.slice.ts:2324` |
| 438 | POST | `/sales/invoices/:id/cancel` | أي: sales.manage/purchases.manage | `sales/sales.slice.ts:2337` |
| 439 | GET | `/sales/print-context` | أي: sales.view/purchases.view/pos.operate | `sales/sales.slice.ts:2267` |
| 440 | GET | `/sales/reports/credit-notes` | أي: sales.view/sales.manage | `sales/sales.slice.ts:2405` |
| 441 | GET | `/sales/reports/credit-overrides` | أي: sales.view/sales.manage | `sales/sales.slice.ts:2345` |
| 442 | GET | `/sales/reports/returns` | أي: sales.view/sales.manage | `sales/sales.slice.ts:2363` |
| 443 | GET | `/sales/reps` | أي: sales.view/purchases.view/pos.operate | `sales/sales.slice.ts:2274` |
| 444 | GET | `/sales/customer-advances` | sales.manage | `sales/customer-advances.slice.ts:246` |
| 445 | POST | `/sales/customer-advances` | sales.manage | `sales/customer-advances.slice.ts:252` |
| 446 | GET | `/sales/customer-advances/:id` | sales.manage | `sales/customer-advances.slice.ts:249` |
| 447 | POST | `/sales/customer-advances/:id/apply` | sales.manage | `sales/customer-advances.slice.ts:256` |
| 448 | GET | `/settings/delete-toggles` | — | `settings/delete-toggles.slice.ts:14` |
| 449 | GET | `/settings/features` | — | `settings/delete-toggles.slice.ts:57` |
| 450 | GET | `/settings/time-display` | — | `settings/delete-toggles.slice.ts:36` |
| 451 | GET | `/settings/print-profiles` | أي: settings.manage/pos.operate/sales.view | `settings/print-profiles.slice.ts:207` |
| 452 | POST | `/settings/print-profiles` | settings.manage | `settings/print-profiles.slice.ts:213` |
| 453 | DELETE | `/settings/print-profiles/:id` | settings.manage | `settings/print-profiles.slice.ts:227` |
| 454 | PUT | `/settings/print-profiles/:id` | settings.manage | `settings/print-profiles.slice.ts:220` |
| 455 | GET | `/shipments` | sales.view | `sales/documents.slice.ts:743` |
| 456 | POST | `/shipments` | sales.manage | `sales/documents.slice.ts:759` |
| 457 | PUT | `/shipments/:id` | sales.manage | `sales/documents.slice.ts:765` |
| 458 | GET | `/shipping/cities` | settings.manage | `shipping/shipping.slice.ts:102` |
| 459 | POST | `/shipping/cities` | settings.manage | `shipping/shipping.slice.ts:105` |
| 460 | PUT | `/shipping/cities/:id` | settings.manage | `shipping/shipping.slice.ts:108` |
| 461 | GET | `/shipping/countries` | settings.manage | `shipping/shipping.slice.ts:92` |
| 462 | POST | `/shipping/countries` | settings.manage | `shipping/shipping.slice.ts:95` |
| 463 | PUT | `/shipping/countries/:id` | settings.manage | `shipping/shipping.slice.ts:98` |
| 464 | GET | `/shipping/methods` | settings.manage | `shipping/shipping.slice.ts:112` |
| 465 | POST | `/shipping/methods` | settings.manage | `shipping/shipping.slice.ts:115` |
| 466 | GET | `/shipping/rates` | settings.manage | `shipping/shipping.slice.ts:119` |
| 467 | POST | `/shipping/rates` | settings.manage | `shipping/shipping.slice.ts:124` |
| 468 | GET | `/stock-counts` | stock.view | `inventory/stock-count.slice.ts:720` |
| 469 | POST | `/stock-counts` | stock.manage | `inventory/stock-count.slice.ts:746` |
| 470 | DELETE | `/stock-counts/:id` | stock.manage | `inventory/stock-count.slice.ts:793` |
| 471 | GET | `/stock-counts/:id` | stock.view | `inventory/stock-count.slice.ts:740` |
| 472 | PUT | `/stock-counts/:id` | stock.manage | `inventory/stock-count.slice.ts:752` |
| 473 | POST | `/stock-counts/:id/approve` | stock.manage | `inventory/stock-count.slice.ts:786` |
| 474 | POST | `/stock-counts/:id/groups` | stock.manage | `inventory/stock-count.slice.ts:774` |
| 475 | POST | `/stock-counts/:id/import` | stock.manage | `inventory/stock-count.slice.ts:780` |
| 476 | POST | `/stock-counts/:id/lines` | stock.manage | `inventory/stock-count.slice.ts:758` |
| 477 | PUT | `/stock-counts/:id/lines/:lineId` | stock.manage | `inventory/stock-count.slice.ts:764` |
| 478 | GET | `/stock-transfers` | stock.view | `inventory/stock-transfer.slice.ts:529` |
| 479 | POST | `/stock-transfers` | stock.manage | `inventory/stock-transfer.slice.ts:557` |
| 480 | DELETE | `/stock-transfers/:id` | stock.manage | `inventory/stock-transfer.slice.ts:608` |
| 481 | GET | `/stock-transfers/:id` | stock.view | `inventory/stock-transfer.slice.ts:551` |
| 482 | PUT | `/stock-transfers/:id` | stock.manage | `inventory/stock-transfer.slice.ts:563` |
| 483 | POST | `/stock-transfers/:id/approve` | stock.manage | `inventory/stock-transfer.slice.ts:594` |
| 484 | POST | `/stock-transfers/:id/lines` | stock.manage | `inventory/stock-transfer.slice.ts:569` |
| 485 | DELETE | `/stock-transfers/:id/lines/:lineId` | stock.manage | `inventory/stock-transfer.slice.ts:585` |
| 486 | PUT | `/stock-transfers/:id/lines/:lineId` | stock.manage | `inventory/stock-transfer.slice.ts:575` |
| 487 | POST | `/stock-transfers/:id/receive` | stock.manage | `inventory/stock-transfer.slice.ts:601` |
| 488 | GET | `/stock-vouchers` | stock.view | `inventory/stock-voucher.slice.ts:539` |
| 489 | POST | `/stock-vouchers` | stock.manage | `inventory/stock-voucher.slice.ts:567` |
| 490 | DELETE | `/stock-vouchers/:id` | stock.manage | `inventory/stock-voucher.slice.ts:617` |
| 491 | GET | `/stock-vouchers/:id` | stock.view | `inventory/stock-voucher.slice.ts:561` |
| 492 | PUT | `/stock-vouchers/:id` | stock.manage | `inventory/stock-voucher.slice.ts:579` |
| 493 | POST | `/stock-vouchers/:id/approve` | stock.manage | `inventory/stock-voucher.slice.ts:610` |
| 494 | POST | `/stock-vouchers/:id/lines` | stock.manage | `inventory/stock-voucher.slice.ts:585` |
| 495 | DELETE | `/stock-vouchers/:id/lines/:lineId` | stock.manage | `inventory/stock-voucher.slice.ts:601` |
| 496 | PUT | `/stock-vouchers/:id/lines/:lineId` | stock.manage | `inventory/stock-voucher.slice.ts:591` |
| 497 | POST | `/stock-vouchers/import-csv` | stock.manage | `inventory/stock-voucher.slice.ts:573` |
| 498 | GET | `/tax-categories` | items.view | `catalog/tax-categories.slice.ts:19` |
| 499 | GET | `/treasury/accounts` | cash.view | `treasury/treasury.slice.ts:816` |
| 500 | POST | `/treasury/accounts` | cash.manage | `treasury/treasury.slice.ts:822` |
| 501 | DELETE | `/treasury/accounts/:id` | cash.manage | `treasury/treasury.slice.ts:835` |
| 502 | PUT | `/treasury/accounts/:id` | cash.manage | `treasury/treasury.slice.ts:829` |
| 503 | GET | `/treasury/accounts/:id/statement` | cash.view | `treasury/treasury.slice.ts:847` |
| 504 | GET | `/treasury/bank-summary` | cash.view | `treasury/treasury.slice.ts:858` |
| 505 | GET | `/treasury/categories` | cash.view | `treasury/treasury.slice.ts:841` |
| 506 | GET | `/treasury/shifts` | cash.view | `treasury/treasury.slice.ts:894` |
| 507 | GET | `/treasury/shifts/:id` | cash.view | `treasury/treasury.slice.ts:912` |
| 508 | POST | `/treasury/shifts/close` | cash.manage | `treasury/treasury.slice.ts:924` |
| 509 | GET | `/treasury/shifts/current` | cash.view | `treasury/treasury.slice.ts:900` |
| 510 | POST | `/treasury/shifts/open` | cash.manage | `treasury/treasury.slice.ts:918` |
| 511 | GET | `/treasury/shifts/policy` | cash.view | `treasury/treasury.slice.ts:906` |
| 512 | GET | `/treasury/transactions` | cash.view | `treasury/treasury.slice.ts:864` |
| 513 | POST | `/treasury/transactions` | cash.manage | `treasury/treasury.slice.ts:880` |
| 514 | POST | `/treasury/transfer` | cash.manage | `treasury/treasury.slice.ts:887` |
| 515 | GET | `/treasury/bank-recon/accounts` | — | `bank-recon/bank-recon.slice.ts:933` |
| 516 | POST | `/treasury/bank-recon/auto-match` | — | `bank-recon/bank-recon.slice.ts:958` |
| 517 | GET | `/treasury/bank-recon/runs` | — | `bank-recon/bank-recon.slice.ts:1007` |
| 518 | POST | `/treasury/bank-recon/runs` | — | `bank-recon/bank-recon.slice.ts:986` |
| 519 | POST | `/treasury/bank-recon/runs/:id/post` | — | `bank-recon/bank-recon.slice.ts:993` |
| 520 | GET | `/treasury/bank-recon/runs/:id/report` | — | `bank-recon/bank-recon.slice.ts:1013` |
| 521 | POST | `/treasury/bank-recon/runs/:id/reverse` | — | `bank-recon/bank-recon.slice.ts:1000` |
| 522 | GET | `/treasury/bank-recon/settings` | — | `bank-recon/bank-recon.slice.ts:939` |
| 523 | GET | `/treasury/bank-recon/statements` | — | `bank-recon/bank-recon.slice.ts:952` |
| 524 | POST | `/treasury/bank-recon/statements/import` | — | `bank-recon/bank-recon.slice.ts:945` |
| 525 | POST | `/treasury/bank-recon/statements/lines/:id/mark-timing` | — | `bank-recon/bank-recon.slice.ts:979` |
| 526 | POST | `/treasury/bank-recon/statements/lines/:id/match` | — | `bank-recon/bank-recon.slice.ts:965` |
| 527 | POST | `/treasury/bank-recon/statements/lines/:id/unmatch` | — | `bank-recon/bank-recon.slice.ts:972` |
| 528 | GET | `/treasury/bank-recon/suspense` | — | `bank-recon/bank-recon.slice.ts:1019` |
| 529 | POST | `/treasury/bank-recon/suspense/:id/classify` | — | `bank-recon/bank-recon.slice.ts:1025` |
| 530 | POST | `/treasury/bank-recon/suspense/:id/reverse-classification` | — | `bank-recon/bank-recon.slice.ts:1032` |
| 531 | GET | `/zatca/config` | settings.manage | `zatca/zatca.slice.ts:292` |
| 532 | PUT | `/zatca/config` | settings.manage | `zatca/zatca.slice.ts:298` |
| 533 | GET | `/zatca/invoices` | settings.manage | `zatca/zatca.slice.ts:304` |
| 534 | GET | `/zatca/invoices/:invoiceId` | sales.manage | `zatca/zatca.slice.ts:310` |
| 535 | POST | `/zatca/invoices/:invoiceId/generate` | sales.manage | `zatca/zatca.slice.ts:316` |
| 536 | POST | `/zatca/invoices/:invoiceId/submit` | sales.manage | `zatca/zatca.slice.ts:322` |
| 537 | GET | `/zatca/status` | settings.manage | `zatca/zatca.slice.ts:286` |

## الملحق ب — نداءات الواجهة مجمّعة بالشاشة
| الملف | عدد المسارات المختلفة | المسارات |
|---|---|---|
| `app/accounting/assets/page.tsx` | 9 | GET `/accounting/assets`<br>GET `/accounting/assets/*`<br>GET `/accounting/assets/report/summary`<br>GET `/parties`<br>GET `/treasury/accounts`<br>POST `/accounting/assets`<br>POST `/accounting/assets/*/dispose`<br>POST `/accounting/assets/*/reverse-disposal`<br>POST `/accounting/assets/run-depreciation` |
| `app/accounting/bank-expenses/page.tsx` | 10 | GET `/accounting/accounts`<br>GET `/accounting/bank-expense-rules`<br>GET `/accounting/bank-expense-rules/runs`<br>GET `/treasury/accounts`<br>POST `/accounting/bank-expense-rules`<br>POST `/accounting/bank-expense-rules/*/*`<br>POST `/accounting/bank-expense-rules/*/resume`<br>POST `/accounting/bank-expense-rules/*/suspend`<br>POST `/accounting/bank-expense-rules/run`<br>PUT `/accounting/bank-expense-rules/*` |
| `app/accounting/bank-recon/page.tsx` | 15 | GET `/accounting/accounts`<br>GET `/treasury/bank-recon/accounts`<br>GET `/treasury/bank-recon/runs`<br>GET `/treasury/bank-recon/runs/*/report`<br>GET `/treasury/bank-recon/statements`<br>GET `/treasury/bank-recon/suspense`<br>POST `/treasury/bank-recon/auto-match`<br>POST `/treasury/bank-recon/runs`<br>POST `/treasury/bank-recon/runs/*/post`<br>POST `/treasury/bank-recon/runs/*/reverse`<br>POST `/treasury/bank-recon/statements/import`<br>POST `/treasury/bank-recon/statements/lines/*/mark-timing` … |
| `app/accounting/budgets/page.tsx` | 7 | GET `/accounting/accounts`<br>GET `/accounting/budgets`<br>GET `/accounting/budgets/*`<br>GET `/accounting/cost-centers`<br>GET `/accounting/reports/budget-vs-actual`<br>POST `/accounting/budgets`<br>POST `/accounting/budgets/*/*` |
| `app/accounting/journals/page.tsx` | 11 | DELETE `/accounting/recurring/*`<br>GET `/accounting/accounts`<br>GET `/accounting/cost-centers`<br>GET `/accounting/currencies`<br>GET `/accounting/journals`<br>GET `/accounting/journals/*`<br>GET `/accounting/recurring`<br>POST `/accounting/journals`<br>POST `/accounting/journals/*/void`<br>POST `/accounting/recurring`<br>POST `/accounting/recurring/run` |
| `app/accounting/page.tsx` | 6 | DELETE `/accounting/accounts/*`<br>GET `/accounting/accounts`<br>GET `/accounting/cost-centers`<br>GET `/accounting/mappings`<br>GET `/accounting/periods`<br>PUT `/accounting/mappings/*` |
| `app/accounting/periods/page.tsx` | 6 | GET `/accounting/periods`<br>GET `/accounting/periods/*/close-report`<br>POST `/accounting/periods`<br>POST `/accounting/periods/*/close-month`<br>POST `/accounting/periods/*/preclose-check`<br>POST `/accounting/periods/*/reverse-close` |
| `app/accounting/reports/page.tsx` | 8 | GET `/accounting/accounts`<br>GET `/accounting/reports/balance-sheet`<br>GET `/accounting/reports/cost-centers`<br>GET `/accounting/reports/general-ledger`<br>GET `/accounting/reports/profit-loss`<br>GET `/accounting/reports/tax-summary`<br>GET `/accounting/reports/trial-balance`<br>POST `/accounting/close-year` |
| `app/accounting/vouchers/page.tsx` | 10 | GET `/accounting/accounts`<br>GET `/accounting/checks`<br>GET `/accounting/open-invoices`<br>GET `/accounting/vouchers`<br>GET `/parties`<br>GET `/treasury/accounts`<br>POST `/accounting/checks`<br>POST `/accounting/checks/*/collect`<br>POST `/accounting/vouchers`<br>POST `/accounting/vouchers/*/cancel` |
| `app/admin/attachment-policies/page.tsx` | 2 | GET `/admin/attachment-policies`<br>PUT `/admin/attachment-policies/*` |
| `app/admin/backup/page.tsx` | 2 | GET `/admin/backup`<br>POST `/admin/restore` |
| `app/crm/page.tsx` | 16 | DELETE `/crm/activities/*`<br>DELETE `/crm/leads/*`<br>DELETE `/crm/sources/*`<br>GET `/crm/leads${qs.toString() ? `<br>GET `/crm/leads/*`<br>GET `/crm/sources`<br>GET `/crm/summary`<br>GET `/crm/tickets`<br>POST `/crm/leads`<br>POST `/crm/leads/*/activities`<br>POST `/crm/leads/*/convert`<br>POST `/crm/sources` … |
| `app/definitions/page.tsx` | 7 | GET `/catalog/categories`<br>GET `/catalog/units`<br>GET `/catalog/warehouses`<br>GET `/customer-classifications`<br>GET `/sales/reps`<br>GET `/shipping/cities`<br>GET `/shipping/countries` |
| `app/documents/page.tsx` | 10 | GET `/*`<br>GET `/*/*`<br>GET `/catalog/warehouses`<br>GET `/parties`<br>GET `/shipments`<br>POST `/*/*/convert`<br>POST `/*/*/status`<br>POST `/shipments/*/*`<br>POST `/shipments/release-expired-reservations`<br>PUT `/shipments/*` |
| `app/hr/page.tsx` | 41 | DELETE `/hr/advances/*`<br>DELETE `/hr/components/*`<br>DELETE `/hr/departments/*`<br>DELETE `/hr/early-permissions/*`<br>DELETE `/hr/latency-tiers/*`<br>GET `/hr/advances`<br>GET `/hr/attendance`<br>GET `/hr/components`<br>GET `/hr/departments`<br>GET `/hr/early-permissions`<br>GET `/hr/employees`<br>GET `/hr/employees/*/components` … |
| `app/installments/page.tsx` | 7 | GET `/installments/due`<br>GET `/installments/plans`<br>GET `/installments/plans/*`<br>GET `/parties`<br>GET `/treasury/accounts`<br>POST `/installments/plans`<br>POST `/installments/schedule/*/pay` |
| `app/inventory/expiry-alerts/page.tsx` | 2 | GET `/inventory/expiry-alerts`<br>POST `/inventory/operations` |
| `app/inventory/nrv-test/page.tsx` | 4 | GET `/admin/settings`<br>GET `/inventory/nrv-status`<br>POST `/inventory/nrv-test`<br>PUT `/admin/settings` |
| `app/inventory/stocktakes/page.tsx` | 7 | GET `/hr/employees`<br>GET `/stock-counts${status ? `<br>GET `/stock-counts/*`<br>GET `/warehouses`<br>POST `/stock-counts`<br>POST `/stock-counts/*/approve`<br>PUT `/stock-counts/*/lines/*` |
| `app/invoices/page.tsx` | 6 | GET `/sales/invoices`<br>GET `/sales/invoices/*`<br>GET `/sales/print-context`<br>POST `/zatca/invoices/*/generate`<br>POST `/zatca/invoices/*/submit`<br>PUT `/sales/invoices/*` |
| `app/login/page.tsx` | 1 | POST `/auth/login` |
| `app/maintenance/page.tsx` | 22 | DELETE `/maintenance/fault-categories/*`<br>DELETE `/maintenance/fault-subcategories/*`<br>DELETE `/maintenance/models/*`<br>DELETE `/maintenance/products/*`<br>DELETE `/maintenance/tickets/*`<br>GET `/items`<br>GET `/maintenance/engineers`<br>GET `/maintenance/fault-categories`<br>GET `/maintenance/fault-subcategories`<br>GET `/maintenance/models`<br>GET `/maintenance/products`<br>GET `/maintenance/reports/services` … |
| `app/mobile-stocktake/page.tsx` | 7 | GET `/catalog/warehouses`<br>GET `/hr/employees`<br>GET `/items`<br>GET `/items/lookup`<br>POST `/stock-counts`<br>POST `/stock-counts/*/approve`<br>POST `/stock-counts/*/lines` |
| `app/page.tsx` | 4 | GET `/inventory/balances`<br>GET `/reports/dashboard`<br>GET `/reports/sales-by-hour`<br>GET `/reports/top-items` |
| `app/pos/page.tsx` | 17 | DELETE `/pos/held/*`<br>GET `/catalog/warehouses`<br>GET `/items`<br>GET `/parties`<br>GET `/pos/held`<br>GET `/sales/invoices`<br>GET `/sales/invoices/*`<br>GET `/sales/print-context${chosen?.profileId ? `<br>GET `/sales/print-context${value ? `<br>GET `/sales/reps`<br>GET `/settings/print-profiles`<br>GET `/treasury/accounts` … |
| `app/purchases/claims/page.tsx` | 6 | GET `/parties`<br>GET `/purchases/claims`<br>GET `/purchases/claims/*`<br>POST `/purchases/claims`<br>POST `/purchases/claims/*/cancel`<br>POST `/purchases/claims/*/settle` |
| `app/purchases/credit-notes/page.tsx` | 6 | GET `/invoices`<br>GET `/parties`<br>GET `/purchases/credit-notes`<br>GET `/purchases/credit-notes/*`<br>POST `/purchases/credit-notes`<br>POST `/purchases/credit-notes/*/cancel` |
| `app/purchases/purchase-orders/page.tsx` | 3 | GET `/orders`<br>POST `/orders/*/convert`<br>POST `/orders/*/status` |
| `app/purchases/supplier-statement/page.tsx` | 2 | GET `/parties`<br>GET `/purchases/suppliers/*/statement` |
| `app/register/page.tsx` | 1 | POST `/auth/register` |
| `app/reminders/page.tsx` | 6 | DELETE `/reminders/*`<br>GET `/reminders*`<br>GET `/reminders/upcoming`<br>POST `/reminders`<br>PUT `/reminders/*`<br>PUT `/reminders/*/done` |
| `app/reports/builder/page.tsx` | 6 | DELETE `/reports/builder/definitions/*`<br>GET `/reports/builder/datasets`<br>GET `/reports/builder/definitions`<br>GET `/reports/builder/export-xlsx`<br>POST `/reports/builder/definitions`<br>POST `/reports/builder/run` |
| `app/reports/page.tsx` | 4 | GET `/*`<br>GET `/reports/pivot/sales`<br>GET `/reports/pivot/stock`<br>GET `/reports/xlsx` |
| `app/restaurant/page.tsx` | 27 | DELETE `/pos/halls/*`<br>DELETE `/pos/modifiers/*`<br>DELETE `/pos/tables/*`<br>GET `/catalog/warehouses`<br>GET `/items`<br>GET `/pos/halls`<br>GET `/pos/kitchen${kitchenColumn ? `<br>GET `/pos/modifiers`<br>GET `/pos/note-templates`<br>GET `/pos/settings`<br>GET `/pos/table-orders`<br>GET `/pos/table-orders/*` … |
| `app/sales/credit-overrides/page.tsx` | 1 | GET `/sales/reports/credit-overrides` |
| `app/sales/customer-advances/page.tsx` | 6 | GET `/invoices`<br>GET `/sales/customer-advances`<br>GET `/sales/customer-advances/*`<br>POST `/parties`<br>POST `/sales/customer-advances`<br>POST `/sales/customer-advances/*/apply` |
| `app/shifts/page.tsx` | 5 | GET `/treasury/shifts`<br>GET `/treasury/shifts/current`<br>GET `/treasury/shifts/policy`<br>POST `/treasury/shifts/close`<br>POST `/treasury/shifts/open` |
| `app/treasury/page.tsx` | 8 | GET `/treasury/accounts`<br>GET `/treasury/categories`<br>GET `/treasury/shifts`<br>GET `/treasury/shifts/current`<br>GET `/treasury/transactions`<br>POST `/treasury/shifts/close`<br>POST `/treasury/shifts/open`<br>POST `/treasury/transactions` |
| `components/AppShell.tsx` | 2 | GET `/inventory/reorder-alerts`<br>GET `/settings/features` |
| `components/AttachmentsPanel.tsx` | 5 | DELETE `/attachments/*`<br>GET `/attachments`<br>GET `/attachments/*`<br>GET `/attachments/limits`<br>POST `/attachments` |
| `components/GapForms.tsx` | 12 | GET `/pricing/versions`<br>POST `/`<br>POST `/hr/salary`<br>POST `/pricing/versions`<br>POST `/pricing/versions/*/approve`<br>POST `/purchases/invoices/*/exception`<br>POST `/sales/credit-notes`<br>POST `/shipping/methods`<br>POST `/shipping/rates`<br>POST `/stock-counts/*/import`<br>POST `/stock-vouchers/import-csv`<br>POST `/treasury/transfer` |
| `components/forms/EntityCombobox.tsx` | 2 | POST `/items`<br>POST `/parties` |
| `components/pos/BarcodeScannerModal.tsx` | 1 | GET `/items/lookup` |
| `components/purchases/NewPurchaseInvoiceModal.tsx` | 4 | GET `/purchases/receipts/*`<br>POST `/items`<br>POST `/parties`<br>POST `/sales/invoices` |
| `components/purchases/PurchaseForms.tsx` | 3 | GET `/orders/*`<br>POST `/orders`<br>POST `/purchases/receipts` |
| `components/screens/AssemblyReportScreen.tsx` | 1 | GET `/items/assembly-availability` |
| `components/screens/AssemblyScreen.tsx` | 6 | GET `/catalog/units`<br>GET `/items`<br>GET `/items/*/components`<br>GET `/items/grouped`<br>POST `/items`<br>PUT `/items/*/components` |
| `components/screens/AuditScreen.tsx` | 2 | GET `/admin/audit`<br>GET `/admin/users` |
| `components/screens/BackupScreen.tsx` | 2 | GET `/admin/backup`<br>POST `/admin/backup/restore` |
| `components/screens/BankAccountsScreen.tsx` | 5 | DELETE `/treasury/accounts/*`<br>GET `/accounting/accounts`<br>GET `/treasury/accounts`<br>POST `/treasury/accounts`<br>PUT `/treasury/accounts/*` |
| `components/screens/BankReportScreen.tsx` | 1 | GET `/treasury/bank-summary` |
| `components/screens/BankTransactionsScreen.tsx` | 4 | GET `/treasury/accounts`<br>GET `/treasury/accounts/*/statement`<br>GET `/treasury/categories`<br>POST `/treasury/transactions` |
| `components/screens/BanksScreen.tsx` | 4 | DELETE `/catalog/banks/*`<br>GET `/catalog/banks`<br>POST `/catalog/banks`<br>PUT `/catalog/banks/*` |
| `components/screens/BranchServiceChargeCard.tsx` | 2 | GET `/pos/settings`<br>PUT `/pos/settings` |
| `components/screens/BranchTransferScreen.tsx` | 13 | DELETE `/branch-transfers/*`<br>DELETE `/branch-transfers/*/lines/*`<br>GET `/branch-transfers`<br>GET `/branch-transfers/*`<br>GET `/catalog/branches`<br>GET `/catalog/warehouses`<br>GET `/items`<br>POST `/branch-transfers`<br>POST `/branch-transfers/*/approve`<br>POST `/branch-transfers/*/cancel`<br>POST `/branch-transfers/*/lines`<br>POST `/branch-transfers/*/receive` … |
| `components/screens/BranchesScreen.tsx` | 3 | GET `/admin/branches`<br>POST `/admin/branches`<br>PUT `/admin/branches/*` |
| `components/screens/ChecksScreen.tsx` | 5 | GET `/checks${qs.toString() ? `<br>GET `/parties`<br>GET `/treasury/accounts`<br>POST `/checks`<br>PUT `/checks/*/status` |
| `components/screens/ColorsScreen.tsx` | 4 | DELETE `/catalog/colors/*`<br>GET `/catalog/colors`<br>POST `/catalog/colors`<br>PUT `/catalog/colors/*` |
| `components/screens/CompanyScreen.tsx` | 1 | PUT `/admin/settings` |
| `components/screens/CurrenciesScreen.tsx` | 2 | GET `/accounting/currencies`<br>POST `/accounting/currencies` |
| `components/screens/DocumentCreateModal.tsx` | 3 | POST `/`<br>POST `/items`<br>POST `/parties` |
| `components/screens/EtaSettingsScreen.tsx` | 4 | GET `/eta/config`<br>GET `/eta/invoices`<br>GET `/eta/status`<br>PUT `/eta/config` |
| `components/screens/ExpiryReportScreen.tsx` | 1 | GET `/inventory/expiry-alerts` |
| `components/screens/GovernoratesScreen.tsx` | 5 | DELETE `/catalog/governorates/*`<br>GET `/catalog/governorates`<br>GET `/shipping/countries`<br>POST `/catalog/governorates`<br>PUT `/catalog/governorates/*` |
| `components/screens/InventoryScreen.tsx` | 5 | GET `/catalog/warehouses`<br>GET `/inventory/balances`<br>GET `/inventory/movements`<br>GET `/inventory/operations`<br>GET `/inventory/reorder-alerts` |
| `components/screens/ItemBalancesScreen.tsx` | 2 | GET `/catalog/warehouses`<br>GET `/inventory/balances` |
| `components/screens/ItemImportScreen.tsx` | 2 | GET `/items/import/template`<br>POST `/items/import` |
| `components/screens/ItemReportScreen.tsx` | 1 | GET `/inventory/balances` |
| `components/screens/ItemsScreen.tsx` | 6 | GET `/catalog/categories`<br>GET `/catalog/units`<br>GET `/items`<br>POST `/items`<br>POST `/items/*/units`<br>PUT `/items/*` |
| `components/screens/LabelsScreen.tsx` | 1 | GET `/items` |
| `components/screens/OpeningBalancesScreen.tsx` | 2 | GET `/parties/opening-balances`<br>POST `/parties/opening-balances` |
| `components/screens/PartiesImportScreen.tsx` | 2 | GET `/parties/import/template`<br>POST `/parties/import` |
| `components/screens/PartiesScreen.tsx` | 8 | DELETE `/parties/*`<br>GET `/admin/users`<br>GET `/customer-classifications`<br>GET `/customer-groups`<br>GET `/parties`<br>GET `/pricing/lists`<br>POST `/parties`<br>PUT `/parties/*` |
| `components/screens/PlatformConsole.tsx` | 6 | DELETE `/platform/tenants/*`<br>GET `/platform/audit`<br>GET `/platform/tenants`<br>PATCH `/platform/tenants/*/activation`<br>PATCH `/platform/tenants/*/billing`<br>POST `/platform/account/password` |
| `components/screens/PriceBulkEditScreen.tsx` | 3 | GET `/catalog/categories`<br>GET `/items`<br>POST `/items/bulk-price` |
| `components/screens/PricingScreen.tsx` | 12 | DELETE `/pricing/coupons/*`<br>DELETE `/pricing/gift-offers/*`<br>DELETE `/pricing/lists/*`<br>GET `/items`<br>GET `/pricing/coupons`<br>GET `/pricing/gift-offers`<br>GET `/pricing/lists`<br>GET `/pricing/lists/*/items`<br>POST `/pricing/coupons`<br>POST `/pricing/gift-offers`<br>POST `/pricing/lists`<br>POST `/pricing/lists/*/lines` |
| `components/screens/PrintAgentPanel.tsx` | 3 | GET `/print-agents`<br>GET `/print-agents/jobs/*`<br>POST `/print-agents/jobs` |
| `components/screens/PrintProfilesScreen.tsx` | 4 | DELETE `/settings/print-profiles/*`<br>GET `/settings/print-profiles`<br>POST `/settings/print-profiles`<br>PUT `/settings/print-profiles/*` |
| `components/screens/ReorderReportScreen.tsx` | 1 | GET `/inventory/reorder-alerts` |
| `components/screens/RestaurantSettingsScreen.tsx` | 2 | GET `/pos/settings`<br>PUT `/pos/settings` |
| `components/screens/RolesSettingsScreen.tsx` | 3 | GET `/admin/permissions`<br>GET `/admin/roles`<br>PUT `/admin/roles/*/permissions` |
| `components/screens/SecuritiesReportScreen.tsx` | 1 | GET `/checks/report` |
| `components/screens/SerialSearchScreen.tsx` | 1 | GET `/inventory/serial-search` |
| `components/screens/ServerSettingsScreen.tsx` | 1 | GET `/admin/support-info` |
| `components/screens/SizesScreen.tsx` | 4 | DELETE `/catalog/sizes/*`<br>GET `/catalog/sizes`<br>POST `/catalog/sizes`<br>PUT `/catalog/sizes/*` |
| `components/screens/StockCountScreen.tsx` | 12 | DELETE `/stock-counts/*`<br>GET `/catalog/categories`<br>GET `/catalog/warehouses`<br>GET `/hr/employees`<br>GET `/items`<br>GET `/stock-counts`<br>GET `/stock-counts/*`<br>POST `/stock-counts`<br>POST `/stock-counts/*/approve`<br>POST `/stock-counts/*/groups`<br>POST `/stock-counts/*/lines`<br>PUT `/stock-counts/*/lines/*` |
| `components/screens/StockReportScreen.tsx` | 4 | GET `/catalog/warehouses`<br>GET `/inventory/balances`<br>GET `/inventory/movements`<br>GET `/items` |
| `components/screens/StockTransferScreen.tsx` | 11 | DELETE `/stock-transfers/*`<br>DELETE `/stock-transfers/*/lines/*`<br>GET `/catalog/warehouses`<br>GET `/items`<br>GET `/stock-transfers`<br>GET `/stock-transfers/*`<br>POST `/stock-transfers`<br>POST `/stock-transfers/*/approve`<br>POST `/stock-transfers/*/lines`<br>POST `/stock-transfers/*/receive`<br>PUT `/stock-transfers/*/lines/*` |
| `components/screens/StockVoucherScreen.tsx` | 10 | DELETE `/stock-vouchers/*`<br>DELETE `/stock-vouchers/*/lines/*`<br>GET `/catalog/warehouses`<br>GET `/items`<br>GET `/stock-vouchers`<br>GET `/stock-vouchers/*`<br>POST `/stock-vouchers`<br>POST `/stock-vouchers/*/approve`<br>POST `/stock-vouchers/*/lines`<br>PUT `/stock-vouchers/*/lines/*` |
| `components/screens/SupportScreen.tsx` | 1 | GET `/admin/support-info` |
| `components/screens/TimeSettingsScreen.tsx` | 1 | GET `/settings/time-display` |
| `components/screens/UsersSettingsScreen.tsx` | 6 | GET `/admin/restrictions/options`<br>GET `/admin/roles`<br>GET `/admin/users`<br>GET `/admin/users/*/restrictions`<br>POST `/admin/users`<br>PUT `/admin/users/*/restrictions` |
| `components/screens/VouchersReportScreen.tsx` | 2 | GET `/catalog/warehouses`<br>GET `/stock-vouchers` |
| `components/screens/ZatcaSettingsScreen.tsx` | 4 | GET `/zatca/config`<br>GET `/zatca/invoices`<br>GET `/zatca/status`<br>PUT `/zatca/config` |
| `lib/api.ts` | 2 | ? `/**`<br>POST `/*/auth/refresh` |
| `lib/delete-toggles.ts` | 1 | GET `/settings/delete-toggles` |
| `lib/offline.ts` | 1 | POST `/**` |
| `lib/print.ts` | 1 | ? `/**` |
| `lib/session.tsx` | 1 | POST `/auth/login` |
| `lib/time.tsx` | 1 | GET `/settings/time-display` |
| `tests/helpers.ts` | 1 | POST `/*/auth/login` |
| `tests/mirror/helpers.ts` | 1 | ? `/**` |
| `tests/mirror/platform-mirror.spec.ts` | 1 | POST `/*/auth/login` |

## الملحق ج — كل حالات عدم تطابق الصلاحية
| الدور | الشاشة | الفعل | المسار | الصلاحية المطلوبة | الملف:السطر |
|---|---|---|---|---|---|
| Accountant | /definitions | GET | `/shipping/cities` | settings.manage | `app/definitions/page.tsx:123` |
| Accountant | /definitions | GET | `/shipping/countries` | settings.manage | `app/definitions/page.tsx:122` |
| Accountant | /inventory/expiry-alerts | POST | `/inventory/operations` | stock.manage | `app/inventory/expiry-alerts/page.tsx:43` |
| Accountant | /invoices | POST | `/zatca/invoices/:invoiceId/generate` | sales.manage | `app/invoices/page.tsx:161` |
| Accountant | /invoices | POST | `/zatca/invoices/:invoiceId/submit` | sales.manage | `app/invoices/page.tsx:175` |
| Accountant | /purchases/purchase-orders | POST | `/orders/:id/convert` | sales.manage | `app/purchases/purchase-orders/page.tsx:36` |
| Accountant | /purchases/purchase-orders | POST | `/orders/:id/status` | sales.manage | `app/purchases/purchase-orders/page.tsx:30` |
| Accountant | (مكوّن) | GET | `/admin/audit` | أي: settings.manage/users.manage | `components/screens/AuditScreen.tsx:30` |
| Accountant | (مكوّن) | GET | `/admin/backup` | users.manage | `components/screens/BackupScreen.tsx:16` |
| Accountant | (مكوّن) | POST | `/admin/backup/restore` | users.manage | `components/screens/BackupScreen.tsx:50` |
| Accountant | (مكوّن) | GET | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:16` |
| Accountant | (مكوّن) | POST | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:33` |
| Accountant | (مكوّن) | PUT | `/admin/branches/:id` | users.manage | `components/screens/BranchesScreen.tsx:32` |
| Accountant | (مكوّن) | GET | `/admin/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:14` |
| Accountant | (مكوّن) | GET | `/admin/restrictions/options` | users.manage | `components/screens/UsersSettingsScreen.tsx:36` |
| Accountant | (مكوّن) | GET | `/admin/roles` | users.manage | `components/screens/RolesSettingsScreen.tsx:13` |
| Accountant | (مكوّن) | PUT | `/admin/roles/:id/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:30` |
| Accountant | (مكوّن) | PUT | `/admin/settings` | settings.manage | `components/screens/CompanyScreen.tsx:43` |
| Accountant | (مكوّن) | GET | `/admin/support-info` | settings.manage | `components/screens/ServerSettingsScreen.tsx:15` |
| Accountant | (مكوّن) | GET | `/admin/users` | users.manage | `components/screens/AuditScreen.tsx:39` |
| Accountant | (مكوّن) | POST | `/admin/users` | users.manage | `components/screens/UsersSettingsScreen.tsx:76` |
| Accountant | (مكوّن) | GET | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:37` |
| Accountant | (مكوّن) | PUT | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:61` |
| Accountant | (مكوّن) | GET | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:14` |
| Accountant | (مكوّن) | PUT | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:29` |
| Accountant | (مكوّن) | GET | `/eta/status` | settings.manage | `components/screens/EtaSettingsScreen.tsx:15` |
| Accountant | (مكوّن) | POST | `/hr/salary` | hr.manage | `components/GapForms.tsx:218` |
| Accountant | (مكوّن) | POST | `/items` | items.manage | `components/forms/EntityCombobox.tsx:86` |
| Accountant | (مكوّن) | POST | `/items/bulk-price` | items.manage | `components/screens/PriceBulkEditScreen.tsx:47` |
| Accountant | (مكوّن) | POST | `/items/import` | items.manage | `components/screens/ItemImportScreen.tsx:62` |
| Accountant | (مكوّن) | GET | `/items/import/template` | items.manage | `components/screens/ItemImportScreen.tsx:20` |
| Accountant | (مكوّن) | POST | `/orders` | sales.manage | `components/purchases/PurchaseForms.tsx:71` |
| Accountant | (مكوّن) | GET | `/pos/settings` | pos.operate | `components/screens/BranchServiceChargeCard.tsx:16` |
| Accountant | (مكوّن) | PUT | `/pos/settings` | items.manage | `components/screens/BranchServiceChargeCard.tsx:29` |
| Accountant | (مكوّن) | POST | `/pricing/versions` | items.manage | `components/GapForms.tsx:85` |
| Accountant | (مكوّن) | POST | `/pricing/versions/:id/approve` | items.manage | `components/GapForms.tsx:90` |
| Accountant | (مكوّن) | GET | `/print-agents` | pos.operate | `components/screens/PrintAgentPanel.tsx:40` |
| Accountant | (مكوّن) | POST | `/print-agents/jobs` | pos.operate | `components/screens/PrintAgentPanel.tsx:98` |
| Accountant | (مكوّن) | GET | `/print-agents/jobs/:id` | pos.operate | `components/screens/PrintAgentPanel.tsx:103` |
| Accountant | (مكوّن) | POST | `/purchases/receipts` | purchases.receive | `components/purchases/PurchaseForms.tsx:152` |
| Accountant | (مكوّن) | POST | `/sales/credit-notes` | أي: sales.manage/pos.operate | `components/GapForms.tsx:47` |
| Accountant | (مكوّن) | POST | `/settings/print-profiles` | settings.manage | `components/screens/PrintProfilesScreen.tsx:65` |
| Accountant | (مكوّن) | PUT | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:63` |
| Accountant | (مكوّن) | DELETE | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:80` |
| Accountant | (مكوّن) | POST | `/shipping/methods` | settings.manage | `components/GapForms.tsx:128` |
| Accountant | (مكوّن) | POST | `/shipping/rates` | settings.manage | `components/GapForms.tsx:134` |
| Accountant | (مكوّن) | POST | `/stock-counts/:id/import` | stock.manage | `components/GapForms.tsx:302` |
| Accountant | (مكوّن) | POST | `/stock-vouchers/import-csv` | stock.manage | `components/GapForms.tsx:301` |
| Accountant | (مكوّن) | GET | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:55` |
| Accountant | (مكوّن) | PUT | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:69` |
| Accountant | (مكوّن) | GET | `/zatca/invoices` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:11` |
| Accountant | (مكوّن) | GET | `/zatca/status` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:56` |
| Cashier | / | GET | `/inventory/balances` | stock.view | `app/page.tsx:24` |
| Cashier | / | GET | `/reports/sales-by-hour` | reports.view | `app/page.tsx:23` |
| Cashier | / | GET | `/reports/top-items` | reports.view | `app/page.tsx:22` |
| Cashier | /definitions | GET | `/shipping/cities` | settings.manage | `app/definitions/page.tsx:123` |
| Cashier | /definitions | GET | `/shipping/countries` | settings.manage | `app/definitions/page.tsx:122` |
| Cashier | /invoices | PUT | `/sales/invoices/:id` | أي: sales.manage/purchases.manage | `app/invoices/page.tsx:82` |
| Cashier | /invoices | POST | `/zatca/invoices/:invoiceId/generate` | sales.manage | `app/invoices/page.tsx:161` |
| Cashier | /invoices | POST | `/zatca/invoices/:invoiceId/submit` | sales.manage | `app/invoices/page.tsx:175` |
| Cashier | /restaurant | POST | `/pos/halls` | items.manage | `app/restaurant/page.tsx:117` |
| Cashier | /restaurant | DELETE | `/pos/halls/:id` | items.manage | `app/restaurant/page.tsx:145` |
| Cashier | /restaurant | POST | `/pos/modifiers` | items.manage | `app/restaurant/page.tsx:136` |
| Cashier | /restaurant | DELETE | `/pos/modifiers/:id` | items.manage | `app/restaurant/page.tsx:154` |
| Cashier | /restaurant | POST | `/pos/note-templates` | items.manage | `app/restaurant/page.tsx:127` |
| Cashier | /restaurant | PUT | `/pos/settings` | items.manage | `app/restaurant/page.tsx:163` |
| Cashier | /restaurant | POST | `/pos/tables` | items.manage | `app/restaurant/page.tsx:193` |
| Cashier | /restaurant | DELETE | `/pos/tables/:id` | items.manage | `app/restaurant/page.tsx:204` |
| Cashier | /sales/customer-advances | POST | `/parties` | parties.manage | `app/sales/customer-advances/page.tsx:80` |
| Cashier | (مكوّن) | GET | `/accounting/accounts` | accounting.view | `components/screens/BankAccountsScreen.tsx:42` |
| Cashier | (مكوّن) | GET | `/accounting/currencies` | accounting.view | `components/screens/CurrenciesScreen.tsx:16` |
| Cashier | (مكوّن) | POST | `/accounting/currencies` | accounting.manage | `components/screens/CurrenciesScreen.tsx:29` |
| Cashier | (مكوّن) | GET | `/admin/audit` | أي: settings.manage/users.manage | `components/screens/AuditScreen.tsx:30` |
| Cashier | (مكوّن) | GET | `/admin/backup` | users.manage | `components/screens/BackupScreen.tsx:16` |
| Cashier | (مكوّن) | POST | `/admin/backup/restore` | users.manage | `components/screens/BackupScreen.tsx:50` |
| Cashier | (مكوّن) | GET | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:16` |
| Cashier | (مكوّن) | POST | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:33` |
| Cashier | (مكوّن) | PUT | `/admin/branches/:id` | users.manage | `components/screens/BranchesScreen.tsx:32` |
| Cashier | (مكوّن) | GET | `/admin/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:14` |
| Cashier | (مكوّن) | GET | `/admin/restrictions/options` | users.manage | `components/screens/UsersSettingsScreen.tsx:36` |
| Cashier | (مكوّن) | GET | `/admin/roles` | users.manage | `components/screens/RolesSettingsScreen.tsx:13` |
| Cashier | (مكوّن) | PUT | `/admin/roles/:id/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:30` |
| Cashier | (مكوّن) | PUT | `/admin/settings` | settings.manage | `components/screens/CompanyScreen.tsx:43` |
| Cashier | (مكوّن) | GET | `/admin/support-info` | settings.manage | `components/screens/ServerSettingsScreen.tsx:15` |
| Cashier | (مكوّن) | GET | `/admin/users` | users.manage | `components/screens/AuditScreen.tsx:39` |
| Cashier | (مكوّن) | POST | `/admin/users` | users.manage | `components/screens/UsersSettingsScreen.tsx:76` |
| Cashier | (مكوّن) | GET | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:37` |
| Cashier | (مكوّن) | PUT | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:61` |
| Cashier | (مكوّن) | GET | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:14` |
| Cashier | (مكوّن) | PUT | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:29` |
| Cashier | (مكوّن) | GET | `/eta/status` | settings.manage | `components/screens/EtaSettingsScreen.tsx:15` |
| Cashier | (مكوّن) | GET | `/hr/employees` | hr.view | `components/screens/StockCountScreen.tsx:39` |
| Cashier | (مكوّن) | POST | `/hr/salary` | hr.manage | `components/GapForms.tsx:218` |
| Cashier | (مكوّن) | GET | `/inventory/balances` | stock.view | `components/screens/InventoryScreen.tsx:20` |
| Cashier | (مكوّن) | GET | `/inventory/expiry-alerts` | stock.view | `components/screens/ExpiryReportScreen.tsx:16` |
| Cashier | (مكوّن) | GET | `/inventory/movements` | stock.view | `components/screens/InventoryScreen.tsx:28` |
| Cashier | (مكوّن) | GET | `/inventory/operations` | stock.view | `components/screens/InventoryScreen.tsx:29` |
| Cashier | (مكوّن) | GET | `/inventory/serial-search` | stock.view | `components/screens/SerialSearchScreen.tsx:23` |
| Cashier | (مكوّن) | POST | `/items` | items.manage | `components/forms/EntityCombobox.tsx:86` |
| Cashier | (مكوّن) | POST | `/items/bulk-price` | items.manage | `components/screens/PriceBulkEditScreen.tsx:47` |
| Cashier | (مكوّن) | POST | `/items/import` | items.manage | `components/screens/ItemImportScreen.tsx:62` |
| Cashier | (مكوّن) | GET | `/items/import/template` | items.manage | `components/screens/ItemImportScreen.tsx:20` |
| Cashier | (مكوّن) | POST | `/orders` | sales.manage | `components/purchases/PurchaseForms.tsx:71` |
| Cashier | (مكوّن) | POST | `/parties` | parties.manage | `components/forms/EntityCombobox.tsx:83` |
| Cashier | (مكوّن) | POST | `/parties/import` | parties.manage | `components/screens/PartiesImportScreen.tsx:62` |
| Cashier | (مكوّن) | GET | `/parties/import/template` | parties.manage | `components/screens/PartiesImportScreen.tsx:20` |
| Cashier | (مكوّن) | POST | `/parties/opening-balances` | parties.manage | `components/screens/OpeningBalancesScreen.tsx:47` |
| Cashier | (مكوّن) | PUT | `/pos/settings` | items.manage | `components/screens/BranchServiceChargeCard.tsx:29` |
| Cashier | (مكوّن) | POST | `/pricing/versions` | items.manage | `components/GapForms.tsx:85` |
| Cashier | (مكوّن) | POST | `/pricing/versions/:id/approve` | items.manage | `components/GapForms.tsx:90` |
| Cashier | (مكوّن) | POST | `/purchases/invoices/:id/exception` | purchases.approve_exception | `components/GapForms.tsx:164` |
| Cashier | (مكوّن) | POST | `/purchases/receipts` | purchases.receive | `components/purchases/PurchaseForms.tsx:152` |
| Cashier | (مكوّن) | GET | `/purchases/receipts/:id` | purchases.view | `components/purchases/NewPurchaseInvoiceModal.tsx:91` |
| Cashier | (مكوّن) | POST | `/settings/print-profiles` | settings.manage | `components/screens/PrintProfilesScreen.tsx:65` |
| Cashier | (مكوّن) | PUT | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:63` |
| Cashier | (مكوّن) | DELETE | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:80` |
| Cashier | (مكوّن) | POST | `/shipping/methods` | settings.manage | `components/GapForms.tsx:128` |
| Cashier | (مكوّن) | POST | `/shipping/rates` | settings.manage | `components/GapForms.tsx:134` |
| Cashier | (مكوّن) | GET | `/stock-counts` | stock.view | `components/screens/StockCountScreen.tsx:37` |
| Cashier | (مكوّن) | GET | `/stock-counts/:id` | stock.view | `components/screens/StockCountScreen.tsx:55` |
| Cashier | (مكوّن) | POST | `/stock-counts/:id/import` | stock.manage | `components/GapForms.tsx:302` |
| Cashier | (مكوّن) | GET | `/stock-transfers` | stock.view | `components/screens/StockTransferScreen.tsx:36` |
| Cashier | (مكوّن) | GET | `/stock-transfers/:id` | stock.view | `components/screens/StockTransferScreen.tsx:50` |
| Cashier | (مكوّن) | GET | `/stock-vouchers` | stock.view | `components/screens/StockVoucherScreen.tsx:33` |
| Cashier | (مكوّن) | GET | `/stock-vouchers/:id` | stock.view | `components/screens/StockVoucherScreen.tsx:47` |
| Cashier | (مكوّن) | POST | `/stock-vouchers/import-csv` | stock.manage | `components/GapForms.tsx:301` |
| Cashier | (مكوّن) | GET | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:55` |
| Cashier | (مكوّن) | PUT | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:69` |
| Cashier | (مكوّن) | GET | `/zatca/invoices` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:11` |
| Cashier | (مكوّن) | GET | `/zatca/status` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:56` |
| SalesRep | / | GET | `/reports/sales-by-hour` | reports.view | `app/page.tsx:23` |
| SalesRep | / | GET | `/reports/top-items` | reports.view | `app/page.tsx:22` |
| SalesRep | /definitions | GET | `/shipping/cities` | settings.manage | `app/definitions/page.tsx:123` |
| SalesRep | /definitions | GET | `/shipping/countries` | settings.manage | `app/definitions/page.tsx:122` |
| SalesRep | /inventory/expiry-alerts | POST | `/inventory/operations` | stock.manage | `app/inventory/expiry-alerts/page.tsx:43` |
| SalesRep | /sales/customer-advances | POST | `/parties` | parties.manage | `app/sales/customer-advances/page.tsx:80` |
| SalesRep | /shifts | POST | `/treasury/shifts/close` | cash.manage | `app/shifts/page.tsx:69` |
| SalesRep | /shifts | POST | `/treasury/shifts/open` | cash.manage | `app/shifts/page.tsx:54` |
| SalesRep | /treasury | POST | `/treasury/shifts/close` | cash.manage | `app/treasury/page.tsx:67` |
| SalesRep | /treasury | POST | `/treasury/shifts/open` | cash.manage | `app/treasury/page.tsx:50` |
| SalesRep | /treasury | POST | `/treasury/transactions` | cash.manage | `app/treasury/page.tsx:82` |
| SalesRep | (مكوّن) | GET | `/accounting/accounts` | accounting.view | `components/screens/BankAccountsScreen.tsx:42` |
| SalesRep | (مكوّن) | GET | `/accounting/currencies` | accounting.view | `components/screens/CurrenciesScreen.tsx:16` |
| SalesRep | (مكوّن) | POST | `/accounting/currencies` | accounting.manage | `components/screens/CurrenciesScreen.tsx:29` |
| SalesRep | (مكوّن) | GET | `/admin/audit` | أي: settings.manage/users.manage | `components/screens/AuditScreen.tsx:30` |
| SalesRep | (مكوّن) | GET | `/admin/backup` | users.manage | `components/screens/BackupScreen.tsx:16` |
| SalesRep | (مكوّن) | POST | `/admin/backup/restore` | users.manage | `components/screens/BackupScreen.tsx:50` |
| SalesRep | (مكوّن) | GET | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:16` |
| SalesRep | (مكوّن) | POST | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:33` |
| SalesRep | (مكوّن) | PUT | `/admin/branches/:id` | users.manage | `components/screens/BranchesScreen.tsx:32` |
| SalesRep | (مكوّن) | GET | `/admin/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:14` |
| SalesRep | (مكوّن) | GET | `/admin/restrictions/options` | users.manage | `components/screens/UsersSettingsScreen.tsx:36` |
| SalesRep | (مكوّن) | GET | `/admin/roles` | users.manage | `components/screens/RolesSettingsScreen.tsx:13` |
| SalesRep | (مكوّن) | PUT | `/admin/roles/:id/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:30` |
| SalesRep | (مكوّن) | PUT | `/admin/settings` | settings.manage | `components/screens/CompanyScreen.tsx:43` |
| SalesRep | (مكوّن) | GET | `/admin/support-info` | settings.manage | `components/screens/ServerSettingsScreen.tsx:15` |
| SalesRep | (مكوّن) | GET | `/admin/users` | users.manage | `components/screens/AuditScreen.tsx:39` |
| SalesRep | (مكوّن) | POST | `/admin/users` | users.manage | `components/screens/UsersSettingsScreen.tsx:76` |
| SalesRep | (مكوّن) | GET | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:37` |
| SalesRep | (مكوّن) | PUT | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:61` |
| SalesRep | (مكوّن) | GET | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:14` |
| SalesRep | (مكوّن) | PUT | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:29` |
| SalesRep | (مكوّن) | GET | `/eta/status` | settings.manage | `components/screens/EtaSettingsScreen.tsx:15` |
| SalesRep | (مكوّن) | GET | `/hr/employees` | hr.view | `components/screens/StockCountScreen.tsx:39` |
| SalesRep | (مكوّن) | POST | `/hr/salary` | hr.manage | `components/GapForms.tsx:218` |
| SalesRep | (مكوّن) | POST | `/items` | items.manage | `components/forms/EntityCombobox.tsx:86` |
| SalesRep | (مكوّن) | POST | `/items/bulk-price` | items.manage | `components/screens/PriceBulkEditScreen.tsx:47` |
| SalesRep | (مكوّن) | POST | `/items/import` | items.manage | `components/screens/ItemImportScreen.tsx:62` |
| SalesRep | (مكوّن) | GET | `/items/import/template` | items.manage | `components/screens/ItemImportScreen.tsx:20` |
| SalesRep | (مكوّن) | POST | `/parties` | parties.manage | `components/forms/EntityCombobox.tsx:83` |
| SalesRep | (مكوّن) | POST | `/parties/import` | parties.manage | `components/screens/PartiesImportScreen.tsx:62` |
| SalesRep | (مكوّن) | GET | `/parties/import/template` | parties.manage | `components/screens/PartiesImportScreen.tsx:20` |
| SalesRep | (مكوّن) | POST | `/parties/opening-balances` | parties.manage | `components/screens/OpeningBalancesScreen.tsx:47` |
| SalesRep | (مكوّن) | GET | `/pos/settings` | pos.operate | `components/screens/BranchServiceChargeCard.tsx:16` |
| SalesRep | (مكوّن) | PUT | `/pos/settings` | items.manage | `components/screens/BranchServiceChargeCard.tsx:29` |
| SalesRep | (مكوّن) | POST | `/pricing/versions` | items.manage | `components/GapForms.tsx:85` |
| SalesRep | (مكوّن) | POST | `/pricing/versions/:id/approve` | items.manage | `components/GapForms.tsx:90` |
| SalesRep | (مكوّن) | GET | `/print-agents` | pos.operate | `components/screens/PrintAgentPanel.tsx:40` |
| SalesRep | (مكوّن) | POST | `/print-agents/jobs` | pos.operate | `components/screens/PrintAgentPanel.tsx:98` |
| SalesRep | (مكوّن) | GET | `/print-agents/jobs/:id` | pos.operate | `components/screens/PrintAgentPanel.tsx:103` |
| SalesRep | (مكوّن) | POST | `/purchases/invoices/:id/exception` | purchases.approve_exception | `components/GapForms.tsx:164` |
| SalesRep | (مكوّن) | POST | `/purchases/receipts` | purchases.receive | `components/purchases/PurchaseForms.tsx:152` |
| SalesRep | (مكوّن) | GET | `/purchases/receipts/:id` | purchases.view | `components/purchases/NewPurchaseInvoiceModal.tsx:91` |
| SalesRep | (مكوّن) | POST | `/settings/print-profiles` | settings.manage | `components/screens/PrintProfilesScreen.tsx:65` |
| SalesRep | (مكوّن) | PUT | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:63` |
| SalesRep | (مكوّن) | DELETE | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:80` |
| SalesRep | (مكوّن) | POST | `/shipping/methods` | settings.manage | `components/GapForms.tsx:128` |
| SalesRep | (مكوّن) | POST | `/shipping/rates` | settings.manage | `components/GapForms.tsx:134` |
| SalesRep | (مكوّن) | POST | `/stock-counts/:id/import` | stock.manage | `components/GapForms.tsx:302` |
| SalesRep | (مكوّن) | POST | `/stock-vouchers/import-csv` | stock.manage | `components/GapForms.tsx:301` |
| SalesRep | (مكوّن) | POST | `/treasury/transfer` | cash.manage | `components/GapForms.tsx:190` |
| SalesRep | (مكوّن) | GET | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:55` |
| SalesRep | (مكوّن) | PUT | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:69` |
| SalesRep | (مكوّن) | GET | `/zatca/invoices` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:11` |
| SalesRep | (مكوّن) | GET | `/zatca/status` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:56` |
| StoreKeeper | / | GET | `/reports/sales-by-hour` | reports.view | `app/page.tsx:23` |
| StoreKeeper | / | GET | `/reports/top-items` | reports.view | `app/page.tsx:22` |
| StoreKeeper | /accounting/assets | GET | `/parties` | parties.view | `app/accounting/assets/page.tsx:78` |
| StoreKeeper | /accounting/assets | GET | `/treasury/accounts` | cash.view | `app/accounting/assets/page.tsx:75` |
| StoreKeeper | /definitions | GET | `/customer-classifications` | parties.view | `app/definitions/page.tsx:120` |
| StoreKeeper | /definitions | GET | `/shipping/cities` | settings.manage | `app/definitions/page.tsx:123` |
| StoreKeeper | /definitions | GET | `/shipping/countries` | settings.manage | `app/definitions/page.tsx:122` |
| StoreKeeper | /inventory/stocktakes | GET | `/hr/employees` | hr.view | `app/inventory/stocktakes/page.tsx:44` |
| StoreKeeper | /mobile-stocktake | GET | `/hr/employees` | hr.view | `app/mobile-stocktake/page.tsx:29` |
| StoreKeeper | /purchases/claims | GET | `/parties` | parties.view | `app/purchases/claims/page.tsx:35` |
| StoreKeeper | /purchases/purchase-orders | GET | `/orders` | sales.view | `app/purchases/purchase-orders/page.tsx:22` |
| StoreKeeper | /purchases/purchase-orders | POST | `/orders/:id/convert` | sales.manage | `app/purchases/purchase-orders/page.tsx:36` |
| StoreKeeper | /purchases/purchase-orders | POST | `/orders/:id/status` | sales.manage | `app/purchases/purchase-orders/page.tsx:30` |
| StoreKeeper | /purchases/supplier-statement | GET | `/parties` | parties.view | `app/purchases/supplier-statement/page.tsx:45` |
| StoreKeeper | (مكوّن) | GET | `/accounting/accounts` | accounting.view | `components/screens/BankAccountsScreen.tsx:42` |
| StoreKeeper | (مكوّن) | GET | `/accounting/currencies` | accounting.view | `components/screens/CurrenciesScreen.tsx:16` |
| StoreKeeper | (مكوّن) | POST | `/accounting/currencies` | accounting.manage | `components/screens/CurrenciesScreen.tsx:29` |
| StoreKeeper | (مكوّن) | GET | `/admin/audit` | أي: settings.manage/users.manage | `components/screens/AuditScreen.tsx:30` |
| StoreKeeper | (مكوّن) | GET | `/admin/backup` | users.manage | `components/screens/BackupScreen.tsx:16` |
| StoreKeeper | (مكوّن) | POST | `/admin/backup/restore` | users.manage | `components/screens/BackupScreen.tsx:50` |
| StoreKeeper | (مكوّن) | GET | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:16` |
| StoreKeeper | (مكوّن) | POST | `/admin/branches` | users.manage | `components/screens/BranchesScreen.tsx:33` |
| StoreKeeper | (مكوّن) | PUT | `/admin/branches/:id` | users.manage | `components/screens/BranchesScreen.tsx:32` |
| StoreKeeper | (مكوّن) | GET | `/admin/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:14` |
| StoreKeeper | (مكوّن) | GET | `/admin/restrictions/options` | users.manage | `components/screens/UsersSettingsScreen.tsx:36` |
| StoreKeeper | (مكوّن) | GET | `/admin/roles` | users.manage | `components/screens/RolesSettingsScreen.tsx:13` |
| StoreKeeper | (مكوّن) | PUT | `/admin/roles/:id/permissions` | users.manage | `components/screens/RolesSettingsScreen.tsx:30` |
| StoreKeeper | (مكوّن) | PUT | `/admin/settings` | settings.manage | `components/screens/CompanyScreen.tsx:43` |
| StoreKeeper | (مكوّن) | GET | `/admin/support-info` | settings.manage | `components/screens/ServerSettingsScreen.tsx:15` |
| StoreKeeper | (مكوّن) | GET | `/admin/users` | users.manage | `components/screens/AuditScreen.tsx:39` |
| StoreKeeper | (مكوّن) | POST | `/admin/users` | users.manage | `components/screens/UsersSettingsScreen.tsx:76` |
| StoreKeeper | (مكوّن) | GET | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:37` |
| StoreKeeper | (مكوّن) | PUT | `/admin/users/:id/restrictions` | users.manage | `components/screens/UsersSettingsScreen.tsx:61` |
| StoreKeeper | (مكوّن) | GET | `/checks/report` | أي: accounting.view/cash.view | `components/screens/SecuritiesReportScreen.tsx:26` |
| StoreKeeper | (مكوّن) | GET | `/customer-classifications` | parties.view | `components/screens/PartiesScreen.tsx:36` |
| StoreKeeper | (مكوّن) | GET | `/customer-groups` | parties.view | `components/screens/PartiesScreen.tsx:35` |
| StoreKeeper | (مكوّن) | GET | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:14` |
| StoreKeeper | (مكوّن) | PUT | `/eta/config` | settings.manage | `components/screens/EtaSettingsScreen.tsx:29` |
| StoreKeeper | (مكوّن) | GET | `/eta/invoices` | sales.view | `components/screens/EtaSettingsScreen.tsx:16` |
| StoreKeeper | (مكوّن) | GET | `/eta/status` | settings.manage | `components/screens/EtaSettingsScreen.tsx:15` |
| StoreKeeper | (مكوّن) | GET | `/hr/employees` | hr.view | `components/screens/StockCountScreen.tsx:39` |
| StoreKeeper | (مكوّن) | POST | `/hr/salary` | hr.manage | `components/GapForms.tsx:218` |
| StoreKeeper | (مكوّن) | POST | `/orders` | sales.manage | `components/purchases/PurchaseForms.tsx:71` |
| StoreKeeper | (مكوّن) | GET | `/orders/:id` | sales.view | `components/purchases/PurchaseForms.tsx:140` |
| StoreKeeper | (مكوّن) | POST | `/parties` | parties.manage | `components/forms/EntityCombobox.tsx:83` |
| StoreKeeper | (مكوّن) | GET | `/parties` | parties.view | `components/screens/ChecksScreen.tsx:41` |
| StoreKeeper | (مكوّن) | POST | `/parties/import` | parties.manage | `components/screens/PartiesImportScreen.tsx:62` |
| StoreKeeper | (مكوّن) | GET | `/parties/import/template` | parties.manage | `components/screens/PartiesImportScreen.tsx:20` |
| StoreKeeper | (مكوّن) | GET | `/parties/opening-balances` | parties.view | `components/screens/OpeningBalancesScreen.tsx:27` |
| StoreKeeper | (مكوّن) | POST | `/parties/opening-balances` | parties.manage | `components/screens/OpeningBalancesScreen.tsx:47` |
| StoreKeeper | (مكوّن) | GET | `/pos/settings` | pos.operate | `components/screens/BranchServiceChargeCard.tsx:16` |
| StoreKeeper | (مكوّن) | GET | `/print-agents` | pos.operate | `components/screens/PrintAgentPanel.tsx:40` |
| StoreKeeper | (مكوّن) | POST | `/print-agents/jobs` | pos.operate | `components/screens/PrintAgentPanel.tsx:98` |
| StoreKeeper | (مكوّن) | GET | `/print-agents/jobs/:id` | pos.operate | `components/screens/PrintAgentPanel.tsx:103` |
| StoreKeeper | (مكوّن) | POST | `/purchases/invoices/:id/exception` | purchases.approve_exception | `components/GapForms.tsx:164` |
| StoreKeeper | (مكوّن) | POST | `/sales/credit-notes` | أي: sales.manage/pos.operate | `components/GapForms.tsx:47` |
| StoreKeeper | (مكوّن) | GET | `/settings/print-profiles` | أي: settings.manage/pos.operate/sales.view | `components/screens/PrintProfilesScreen.tsx:23` |
| StoreKeeper | (مكوّن) | POST | `/settings/print-profiles` | settings.manage | `components/screens/PrintProfilesScreen.tsx:65` |
| StoreKeeper | (مكوّن) | PUT | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:63` |
| StoreKeeper | (مكوّن) | DELETE | `/settings/print-profiles/:id` | settings.manage | `components/screens/PrintProfilesScreen.tsx:80` |
| StoreKeeper | (مكوّن) | POST | `/shipping/methods` | settings.manage | `components/GapForms.tsx:128` |
| StoreKeeper | (مكوّن) | POST | `/shipping/rates` | settings.manage | `components/GapForms.tsx:134` |
| StoreKeeper | (مكوّن) | GET | `/treasury/accounts` | cash.view | `components/screens/BankAccountsScreen.tsx:37` |
| StoreKeeper | (مكوّن) | GET | `/treasury/accounts/:id/statement` | cash.view | `components/screens/BankTransactionsScreen.tsx:28` |
| StoreKeeper | (مكوّن) | GET | `/treasury/bank-summary` | cash.view | `components/screens/BankReportScreen.tsx:17` |
| StoreKeeper | (مكوّن) | GET | `/treasury/categories` | cash.view | `components/screens/BankTransactionsScreen.tsx:55` |
| StoreKeeper | (مكوّن) | POST | `/treasury/transfer` | cash.manage | `components/GapForms.tsx:190` |
| StoreKeeper | (مكوّن) | GET | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:55` |
| StoreKeeper | (مكوّن) | PUT | `/zatca/config` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:69` |
| StoreKeeper | (مكوّن) | GET | `/zatca/invoices` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:11` |
| StoreKeeper | (مكوّن) | GET | `/zatca/status` | settings.manage | `components/screens/ZatcaSettingsScreen.tsx:56` |
