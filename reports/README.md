# reports/ — مركز التقارير

كل تقارير المشروع في مكان واحد. **الجذر يحتفظ فقط بالمستندات الحيّة:**
`ERP-GAP-REGISTER.md` (سجل الفجوات/TD — يُحدَّث باستمرار) · `ERP-COVERAGE-MAP.md` · `ERP-ROADMAP.md` · `ERP-FINANCIAL-RISK-REVIEW.md` · `ERP-OPERATIONAL-READINESS.md` · `POSTING-CONFIG-RULE.md` (قاعدة posting.ts).

> النقل تم كله بـ `git mv` — تاريخ الملفات محفوظ بالكامل. **لا تُعدَّل التقارير التاريخية.**

## البنية

| المجلد | المحتوى | الفترة |
|---|---|---|
| `campaign-2026-12/` | حملة الاختبار الشاملة النهائية (6 تقارير + مخرج verdict الخام المحلي) | ديسمبر 2026 |
| `batches/` | تقارير مجموعات البناء B1–B6.1 وC1–C4 + بوابة التكامل `INT-gate-report` | نوفمبر 2026 |
| `td/` | تقارير البنود المعمّقة TD44 · TD45 · TD52 · TD53 · TD70 | نوفمبر 2026 |
| `gap/` | تقارير الفجوات GAP-01…GAP-08 (بما فيها pre-checks) | أكتوبر–نوفمبر 2026 |
| `gl/` | GL-10 (تقرير + إجابات النطاق) · P3.0 فحص حسابات GL · تصعيد GL-kind | نوفمبر 2026 |
| `phases/` | تقارير التحقق P1–P3.3 · `SMOKE-ISOLATED-LAST` · `TIME-ROLLOUT` | أكتوبر–نوفمبر 2026 |
| `status/` | `STATE-OF-THE-UNION` · قائمتا الإقفال (Sales · Phase-2) | نوفمبر 2026 |

## حملة الاختبار 2026-12 (الأخيرة) — `campaign-2026-12/`

| التقرير | النتيجة | Commit |
|---|---|---|
| `VERDICT-BASELINE.md` | PASS — 0 findings | `230730f` |
| `PLAYWRIGHT-REPORT.md` | 8/8 (positive + negative) | `d434bff` |
| `TESTERARMY-REPORT.md` | 5/5 cross-layer | `767f1a9` |
| `PRUFGATE-REPORT.md` | 0 findings بعد إصلاح 8 silent catches | `00a2d2b` |
| `CLOSEBENCH-REPORT.md` | 10/10 — TD-88 مُسجَّل | `a3021c4` |
| `GL-CROSSVAL-REPORT.md` | 10/10 core + 6/6 sub + isolation PASS | `3bec982` |
| `verdict-report.json` | المخرج الخام لآخر تشغيل verdict (PASS · 0 findings) — ملف محلي غير متتبَّع (مغطّى بـ .gitignore) | — |

## العدّاد

- `batches/` = 25 ملفًا · `td/` = 16 · `gap/` = 12 · `gl/` = 4 · `phases/` = 9 · `status/` = 3 · `campaign-2026-12/` = 6 متتبَّعة.
