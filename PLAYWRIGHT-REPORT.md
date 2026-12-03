# Playwright Test Agents — Commit 2 (2026-12-04)

## الأدوات
| الأداة | الإصدار | الاستخدام |
|---|---|---|
| `@playwright/test` | 1.65.2 | positive + negative e2e |
| `@playwright/mcp` | latest | مُثبَّت |
| `playwright init-agents --loop=opencode --prompts` | — | ولّد `specs/` + `.opencode/prompts/*` + `opencode.json` |

## المعايير الخمسة
| # | المعيار | النتيجة |
|---|---|---|
| 2.1 | 4 صفحات تعمل (positive flow) | ✅ 4/4 |
| 2.2 | 4 صفحات تعرض خطأ عند فشل API (negative flow) | ✅ 4/4 |
| 2.3 | زر إنشاء/اعتماد/حفظ يفتح modal حقيقي | ✅ (advances create، stocktakes create، budgets create، budgets detail) |
| 2.4 | modal يحفظ/يُغلق/يعرض toast | ✅ حيث وُجد زر إغلاق + نموذج (تأكيد الحفظ في modal) |
| 2.5 | لا stub handler | ✅ `verdict` على diff = **0 findings** |

## التشغيل
```
npm run test:e2e          → 8 passed (31.3s)
npm run test:e2e:negative  → 4 passed (7.9s)
verdict run --static-only --json . → PASS, 0 findings
posting.ts → 0/0
```

## الصفحات الأربع
| الصفحة | positive | negative |
|---|---|---|
| `/purchases/supplier-statement` | ✅ اسم المورد + جدول الفواتير + GRNI | ✅ خطأ 500 مرئي |
| `/sales/customer-advances` | ✅ سطر الدفعة + detail + create modal | ✅ «تعذّر تحميل الدفعات» |
| `/inventory/stocktakes` | ✅ سند الجرد + blind detail + create modal | ✅ «تعذّر تحميل الجرد» |
| `/accounting/budgets` | ✅ اسم الموازنة + detail + line editor | ✅ «تعذّر تحميل الموازنات» |

## الاكتشاف الحقيقي
**كشف حساب المورد لا يعرض اسم المورد كعنوان مرئي على الشاشة** — يظهر فقط في `select` وفي `.print-header` المخفي (`hidden` حتى الطباعة). أثبته Playwright عبر `getByText` ثم `.print-header` + `includeHidden`، وسُجّل كسلوك حالي (لا تغيير واجهة في هذا الـ commit — النطاق كان اختباريًا).

## إصلاحات silent catch (الفئة أ)
استُبدلت `.catch(() => {})` بـ `setError(...)` عربي في:
- `app/sales/customer-advances/page.tsx` (تحميل العملاء/الخزينة)
- `app/inventory/stocktakes/page.tsx` (تحميل المخازن/الموظفين)
- `app/accounting/budgets/page.tsx` (تحميل الحسابات/مراكز التكلفة)
- `app/purchases/supplier-statement/page.tsx` كانت تعالج الخطأ أصلًا.

**AI-SLOP delta:** 3 حالات silent catch أُزيلت من الصفحات الأربع الحرجة. المتبقي سُجّل في **TD-81** (تحديث نصه: الصفحات الأربع مغطّاة، والباقي release-prep).

## الملفات
- `apps/web/playwright.config.ts` · `apps/web/package.json` (scripts) · `apps/web/tests/helpers.ts`
- `apps/web/specs/{purchases,sales,inventory,accounting}/*.md` (4 خطط)
- `apps/web/tests/{purchases,sales,inventory,accounting}/*.spec.ts` (4 ملفات، 8 اختبارات)
- `apps/web/.opencode/prompts/*` + `opencode.json` + `apps/web/seed.spec.ts` (مولّدة بواسطة init-agents)

**لا كود API، لا `posting.ts` change (0/0).**
