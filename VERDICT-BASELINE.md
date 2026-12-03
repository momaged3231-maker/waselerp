# Verdict / AI-SLOP — Baseline (2026-12-04)

**نطاق الفحص:** آخر 5 commits (`HEAD~5..HEAD`) + `apps/api/src` + `apps/web`.

## الأدوات
| الأداة | الإصدار | الأمر |
|---|---|---|
| myverdict (`verdict`) | 0.1.2 | `verdict run --diff-range HEAD~5..HEAD --static-only --json .` |
| ai-slop-detector | 3.20.0 | `ai-slop-detector apps/api/src --format json --include-tests --output tools/slop-report-initial.json` |
| ai-slop-detector | 3.20.0 | `ai-slop-detector apps/web --format json --include-tests --output tools/slop-report-web.json` |

## 1) Verdict — نتيجة كاشف "الأكاذيب"
```
verdict: PASS
checks_run=5 · checks_failed=0 · total_findings=0 · diff_range=HEAD~5..HEAD
```
**لا دالة ميتة، ولا اختبار فارغ، ولا استيراد وهمي اكتشفها Verdict في آخر 5 commits.** (`tools/verdict-baseline.json`)

## 2) AI-SLOP — أرقام إجمالية
| المسار | ملفات | ملفات فيهن issues | متوسط deficit | weighted | status | إجمالي findings | high / medium / low |
|---|---:|---:|---:|---:|---|---:|---:|
| `apps/api/src` | 74 | 32 (49 ملف فيه issue) | 23.64 | 39.16 | suspicious | 697 | 667 / 26 / 4 |
| `apps/web` | 170 | 38 (141 ملف فيه issue) | 15.63 | 31.19 | suspicious | 706 | 499 / 201 / 6 |

**صفر Critical في الاثنين.** `coherence_level = none`، `structural_coherence = 1.0`.

## 3) نمط الاكتشافات (ليس مجرد أرقام)
| Pattern | API | Web | المعنى |
|---|---:|---:|---|
| `js_any_type` | 653 | 496 | استخدم `any` بدل نوع محدد — يعطّل فحص الأنواع |
| `js_double_equals` | 26 | 50 | `==` بدل `===` |
| `js_callback_hell` | 14 | 3 | تداخل callbacks |
| `js_empty_arrow` | 0 | 102 | دالة فارغة — في الغالب `.catch(() => {})` يبتلع الخطأ بصمت |
| `js_var_usage` | 0 | 49 | استخدام `var` |
| `js_console_log` | 4 | 6* | `console.log` متبقٍ (*6 من مخرجات `apps/web/out/_next` المولّدة — ضجيج بناء) |

## 4) قائمة محددة بأعلى الملفات (API)
| الملف | slop | التوزيع | مثال حرفي |
|---|---:|---|---|
| `modules/accounting/accounting.slice.ts` | 50.0 | 118 `any` + 4 `==` + 1 callback | L63 `js_any_type` |
| `modules/hr/hr.slice.ts` | 50.0 | 52 `any` + 1 callback | L89 `js_any_type` |
| `modules/bank-recon/bank-recon.slice.ts` | 50.0 | 36 `any` + 3 `==` + 1 callback | L93 `js_any_type` |
| `modules/bank-expenses/bank-expenses.slice.ts` | 50.0 | 22 `any` + 1 callback | L38 `js_any_type` |
| `modules/catalog/catalog.slice.ts` | 50.0 | 25 `any` | L59 `js_any_type` |
| `modules/fixed-assets/fixed-assets.slice.ts` | 50.0 | 24 `any` + 1 `==` | L34 `js_any_type` |
| `modules/admin/admin.slice.ts` | 50.0 | 20 `any` | L22 `js_any_type` |
| `modules/backup/backup.slice.ts` | 50.0 | 14 `any` | L18 `js_any_type` |

## 5) قائمة محددة بأعلى الملفات (Web)
| الملف | slop | التوزيع |
|---|---:|---|
| `app/pos/page.tsx` | 50.0 | 10 `empty_arrow` + 24 `any` + 1 callback |
| `app/hr/page.tsx` | 50.0 | 30 `any` |
| `app/maintenance/page.tsx` | 50.0 | 21 `any` |
| `app/accounting/journals/page.tsx` | 50.0 | 3 `empty_arrow` + 10 `any` |
| `app/accounting/bank-recon/page.tsx` | 50.0 | 13 `any` + 1 `empty_arrow` |
| `app/accounting/budgets/page.tsx` | 50.0 | 10 `any` + 1 `empty_arrow` |
| `app/crm/page.tsx` | 50.0 | 13 `any` |
| `app/inventory/stocktakes/page.tsx` | <50 | `any` + 1 `empty_arrow` (L48) |

**أمثلة `empty_arrow` حرفية (صمت عند الفشل، لا زر ميت):**
- `apps/web/app/accounting/journals/page.tsx:75-77` — `.catch(() => {})` على تحميل الحسابات/مراكز التكلفة/العملات.
- `apps/web/app/inventory/stocktakes/page.tsx:48` — `.catch(() => {})` على تحميل المخازن/الموظفين.
- `apps/web/app/pos/page.tsx:102` — `js_empty_arrow`.

**أمثلة `console.log` متبقية:** `apps/api/src/cli/seed.ts:389,413,454,457` (رسائل seed — مقبولة).

## 6) الحكم
- **Verdict:** لا مزيف مُكتشف في آخر 5 commits — **PASS**.
- **AI-SLOP:** لا `dead_code` ولا "استيراد وهمي" في التقارير؛ المشكلة الحقيقية هي **653+496 استخدامًا لـ `any`** و**102 حالة `.catch(() => {})` صامتة في الواجهة**.
- **أول بند إصلاح مقترح (Commit 2):** استبدال `.catch(() => {})` بمعالجة خطأ عربية/toast في الشاشات المذكورة — هذا «صمت حقيقي» يخفي فشل التحميل.
- **`posting.ts`:** `git diff --numstat` → **0 0** (لم يُمسّ).

## الملفات الناتجة
- `tools/verdict-baseline.json`
- `tools/slop-report-initial.json`
- `tools/slop-report-web.json`
- `VERDICT-BASELINE.md` (هذا الملف)
