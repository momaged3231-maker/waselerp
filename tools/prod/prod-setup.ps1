<#
  WaselERP — Production Database Setup (run on YOUR machine, never share the URL)
  Owner authorization 2026-12-05: existing DATABASE_URL + WIPE approved + fresh empty DB.

  Usage (PowerShell):
    $env:DATABASE_URL = "postgresql://...pooler.supabase.com:6543/postgres"   # WITHOUT sslmode
    powershell -File tools\prod\prod-setup.ps1 -ConfirmWipe           # unattended
    powershell -File tools\prod\prod-setup.ps1                        # interactive (types WIPE)

  Sequence: safety summary -> wipe -> migrate-all -> seed -> seed-reference -> verify.
#>
param([switch]$ConfirmWipe)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')

if (-not $env:DATABASE_URL) {
  Write-Error 'DATABASE_URL is not set. Example: $env:DATABASE_URL = "postgresql://...pooler.supabase.com:6543/postgres"'
  exit 1
}
if ($env:DATABASE_URL -match 'sslmode=') {
  Write-Warning 'الرابط يحتوي sslmode — مصدر أعطال معروف مع pg الحديثة. جهّز الرابط بدون ?sslmode= وأعد المحاولة.'
  exit 1
}

Write-Host '=== WaselERP — Production Setup ===' -ForegroundColor Cyan
Write-Host '⚠ DESTRUCTIVE: سيتم مسح كل بيانات القاعدة المستهدفة (تصريح مالك موثق 2026-12-05)' -ForegroundColor Yellow
node tools/prod/verify-prod.js pre
if (-not $ConfirmWipe) {
  $a = Read-Host 'للمتابعة اكتب WIPE بالحروف الكبيرة'
  if ($a -cne 'WIPE') { Write-Error 'أُلغيت العملية.'; exit 1 }
}

Write-Host '`n[1/5] WIPE (DROP SCHEMA public CASCADE)' -ForegroundColor Cyan
node tools/pg/wipe-db.js --yes

Write-Host '`n[2/5] SCHEMA + all migrations' -ForegroundColor Cyan
node tools/pg/migrate-all.js postgres

Write-Host '`n[3/5] SEED (admin + branch + treasury + chart of accounts)' -ForegroundColor Cyan
Push-Location apps/api
npx ts-node --transpile-only src/cli/seed.ts
Pop-Location

Write-Host '`n[4/5] SEED-REFERENCE (governorates + banks/colors/sizes + cash links)' -ForegroundColor Cyan
node tools/pg/seed-reference.js postgres

Write-Host '`n[5/5] VERIFY' -ForegroundColor Cyan
node tools/prod/verify-prod.js post

Write-Host '`n✅ PRODUCTION DATABASE READY — قاعدة فاضية بمخطط كامل + بيانات أساسية.' -ForegroundColor Green
Write-Host 'التالي: انشر الـAPI (docs/PRODUCTION-ROLLOUT.md) ثم ادخل البيانات الحقيقية بالدليل العملي.' -ForegroundColor Green
