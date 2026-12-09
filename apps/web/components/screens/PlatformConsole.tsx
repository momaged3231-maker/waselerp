'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useTheme } from '@/lib/theme';
import { formatDateTime } from '@/lib/time';
import { IconBuilding, IconLogout, IconSun, IconMoon, IconUsers, IconClipboardCheck } from '@/components/icons';

type Company = {
  id: number;
  code: string;
  schemaName: string;
  name: string;
  status: 'trial' | 'paid';
  trialEndsAt: string | null;
  isActive: boolean;
  notes: string | null;
  createdAt: string;
  userCount: number;
};

type Summary = { total: number; active: number; suspended: number; trial: number; paid: number };

type AuditRow = {
  auditId: number;
  action: string;
  entity: string;
  entityId: string | null;
  details: string | null;
  ip: string | null;
  createdAt: string;
  userName: string | null;
  userFullName: string | null;
};

/**
 * لوحة تحكم المنصة — شاشة مدير النظام (super admin).
 *
 * تعمل على مستوى «المنصة» لا على مستوى شركة: تعرض كل الشركات المسجّلة،
 * وتتحكم في التفعيل والفوترة، وتحذف شركة نهائيًا (DROP SCHEMA) بتأكيد
 * صريح من كود الشركة، مع سجل تدقيق كامل.
 */
export default function PlatformConsole() {
  const router = useRouter();
  const { session, loading, logout } = useSession();
  const { theme, toggle: toggleTheme } = useTheme();

  const [tab, setTab] = useState<'companies' | 'audit'>('companies');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // Form state for the per-company controls.
  const [billingDraft, setBillingDraft] = useState<Record<number, { status: string; trialEndsAt: string }>>({});
  const [deleting, setDeleting] = useState<Company | null>(null);
  const [deleteCode, setDeleteCode] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState('');

  const isPlatformAdmin = !!session?.user?.isPlatformAdmin;

  useEffect(() => {
    if (!loading && !session) router.replace('/login/');
  }, [loading, session, router]);

  // A company user must see *why* they are bounced, not a blank screen.
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    if (!loading && session && !isPlatformAdmin) setDenied(true);
  }, [loading, session, isPlatformAdmin]);

  async function loadCompanies() {
    setError('');
    try {
      const result = await apiFetch<{ companies: Company[]; summary: Summary }>('/platform/tenants');
      setCompanies(result.companies ?? []);
      setSummary(result.summary ?? null);
    } catch (e: any) {
      setError(e?.message ?? 'تعذر تحميل قائمة الشركات');
    }
  }

  async function loadAudit() {
    setError('');
    try {
      setAudit(await apiFetch<AuditRow[]>('/platform/audit?limit=200'));
    } catch (e: any) {
      setError(e?.message ?? 'تعذر تحميل سجل العمليات');
    }
  }

  useEffect(() => {
    if (!isPlatformAdmin) return;
    loadCompanies();
    loadAudit();
  }, [isPlatformAdmin]);

  function draftFor(company: Company) {
    return billingDraft[company.id] ?? {
      status: company.status,
      trialEndsAt: company.trialEndsAt ?? '',
    };
  }

  async function saveBilling(company: Company) {
    const draft = draftFor(company);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch(`/platform/tenants/${company.id}/billing`, {
        method: 'PATCH',
        body: {
          status: draft.status,
          trialEndsAt: draft.status === 'trial' ? (draft.trialEndsAt || null) : null,
        },
      });
      setMessage(`تم تحديث حالة «${company.name}»`);
      setBillingDraft((prev) => {
        const next = { ...prev };
        delete next[company.id];
        return next;
      });
      await loadCompanies();
    } catch (e: any) {
      setError(e?.message ?? 'تعذر تحديث حالة الشركة');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActivation(company: Company) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await apiFetch(`/platform/tenants/${company.id}/activation`, {
        method: 'PATCH',
        body: { isActive: !company.isActive },
      });
      setMessage(company.isActive ? `تم إيقاف «${company.name}»` : `تم تفعيل «${company.name}»`);
      await loadCompanies();
    } catch (e: any) {
      setError(e?.message ?? 'تعذر تغيير حالة التفعيل');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteError('');
    // The typed code is checked here first so a typo never reaches the API —
    // the server checks it again (the server is the real guard).
    if (deleteCode.trim().toUpperCase() !== deleting.code.trim().toUpperCase()) {
      setDeleteError(`كود الشركة غير مطابق — اكتب «${deleting.code}»`);
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/platform/tenants/${deleting.id}`, {
        method: 'DELETE',
        body: { confirm: deleteCode },
      });
      setMessage(`تم حذف «${deleting.name}» نهائيًا`);
      setDeleting(null);
      setDeleteCode('');
      await loadCompanies();
      await loadAudit();
    } catch (e: any) {
      setDeleteError(e?.message ?? 'تعذر حذف الشركة');
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setPasswordError('');
    setPasswordMessage('');
    try {
      await apiFetch('/platform/account/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setPasswordMessage('تم تغيير كلمة المرور — استخدمها في الدخول القادم');
      setCurrentPassword('');
      setNewPassword('');
    } catch (e: any) {
      setPasswordError(e?.message ?? 'تعذر تغيير كلمة المرور');
    } finally {
      setBusy(false);
    }
  }

  if (loading || !session) {
    return <div className="min-h-screen flex items-center justify-center text-slate-400">جارٍ التحميل…</div>;
  }
  if (!isPlatformAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
        <div className="card p-6 max-w-md text-center space-y-3">
          <h1 className="font-extrabold text-lg">لوحة المنصة</h1>
          <p className="text-sm text-slate-600" data-testid="platform-denied">
            هذه الصفحة متاحة لمدير المنصة فقط
          </p>
          <button className="btn-primary w-full" onClick={() => router.push('/')}>
            العودة إلى نظام الشركة
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100">
      {/* Top bar */}
      <header className="sticky top-0 z-20 bg-navy-900 text-white">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center gap-3">
          <IconBuilding className="w-5 h-5 text-brand-300" />
          <h1 className="font-extrabold text-[15px]">لوحة تحكم المنصة</h1>
          <span className="badge bg-white/10 text-brand-200">WaselERP · مدير المنصة</span>
          <div className="flex-1" />
          <span className="text-xs text-slate-400 hidden sm:block">@{session.user.userName}</span>
          <button
            onClick={toggleTheme}
            title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'}
            aria-label={theme === 'dark' ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن'}
            className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            {theme === 'dark' ? <IconSun className="w-5 h-5" /> : <IconMoon className="w-5 h-5" />}
          </button>
          <button
            onClick={logout}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
            className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
          >
            <IconLogout className="w-[18px] h-[18px]" />
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 lg:p-6 space-y-4">
        {/* Summary */}
        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: 'إجمالي الشركات', value: summary.total },
              { label: 'نشطة', value: summary.active },
              { label: 'موقوفة', value: summary.suspended },
              { label: 'تجريبية', value: summary.trial },
              { label: 'مدفوعة', value: summary.paid },
            ].map((card) => (
              <div key={card.label} className="card p-4">
                <div className="text-xs text-slate-500 font-semibold">{card.label}</div>
                <div className="text-2xl font-extrabold text-slate-800 mt-1" data-testid={`summary-${card.label}`}>
                  {card.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Tabs */}
        <div className="flex items-center gap-2">
          <button
            className={tab === 'companies' ? 'btn-primary' : 'btn-soft'}
            onClick={() => setTab('companies')}
            data-testid="tab-companies"
          >
            <IconUsers className="w-4 h-4" /> الشركات
          </button>
          <button
            className={tab === 'audit' ? 'btn-primary' : 'btn-soft'}
            onClick={() => setTab('audit')}
            data-testid="tab-audit"
          >
            <IconClipboardCheck className="w-4 h-4" /> سجل العمليات
          </button>
        </div>

        {error && (
          <div className="card p-4 border-rose-200 bg-rose-50 text-rose-700 text-sm" data-testid="platform-error">
            {error}
          </div>
        )}
        {message && (
          <div className="card p-4 border-emerald-200 bg-emerald-50 text-emerald-700 text-sm" data-testid="platform-message">
            {message}
          </div>
        )}

        {tab === 'companies' ? (
          <div className="card">
            <div className="card-title"><span>الشركات المسجّلة ({companies.length})</span></div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>الشركة</th>
                    <th>الكود</th>
                    <th>المخطط</th>
                    <th>المستخدمون</th>
                    <th>الفوترة</th>
                    <th>نهاية التجربة</th>
                    <th>الحالة</th>
                    <th>إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {companies.map((company) => {
                    const draft = draftFor(company);
                    return (
                      <tr key={company.id} data-testid={`company-row-${company.code}`}>
                        <td className="font-semibold">{company.name}</td>
                        <td dir="ltr" className="font-mono text-xs">{company.code}</td>
                        <td dir="ltr" className="font-mono text-xs text-slate-500">{company.schemaName}</td>
                        <td>{company.userCount}</td>
                        <td>
                          <select
                            className="input w-32"
                            aria-label={`حالة الفوترة — ${company.name}`}
                            value={draft.status}
                            onChange={(e) =>
                              setBillingDraft((prev) => ({
                                ...prev,
                                [company.id]: { ...draft, status: e.target.value },
                              }))
                            }
                          >
                            <option value="trial">تجريبي</option>
                            <option value="paid">مدفوع</option>
                          </select>
                        </td>
                        <td>
                          {draft.status === 'trial' ? (
                            <input
                              type="date"
                              className="input w-40"
                              aria-label={`نهاية التجربة — ${company.name}`}
                              value={draft.trialEndsAt}
                              onChange={(e) =>
                                setBillingDraft((prev) => ({
                                  ...prev,
                                  [company.id]: { ...draft, trialEndsAt: e.target.value },
                                }))
                              }
                            />
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td>
                          <span
                            className={company.isActive
                              ? 'badge bg-emerald-50 text-emerald-700'
                              : 'badge bg-rose-50 text-rose-700'}
                          >
                            {company.isActive ? 'مفعّلة' : 'موقوفة'}
                          </span>
                        </td>
                        <td>
                          <div className="flex items-center gap-1.5">
                            <button
                              className="btn-soft !min-h-[34px] !px-3 !text-xs"
                              disabled={busy}
                              onClick={() => saveBilling(company)}
                              data-testid={`save-billing-${company.code}`}
                            >
                              حفظ الفوترة
                            </button>
                            <button
                              className="btn-soft !min-h-[34px] !px-3 !text-xs"
                              disabled={busy}
                              onClick={() => toggleActivation(company)}
                              data-testid={`toggle-activation-${company.code}`}
                            >
                              {company.isActive ? 'إيقاف' : 'تفعيل'}
                            </button>
                            <button
                              className="btn-danger !min-h-[34px] !px-3 !text-xs"
                              disabled={busy || company.schemaName === 'public'}
                              title={company.schemaName === 'public' ? 'الشركة الافتراضية لا يمكن حذفها' : 'حذف نهائي'}
                              onClick={() => { setDeleting(company); setDeleteCode(''); setDeleteError(''); }}
                              data-testid={`delete-company-${company.code}`}
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {companies.length === 0 && (
                    <tr><td colSpan={8} className="text-center text-slate-400 py-8">لا توجد شركات مسجّلة</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="card">
            <div className="card-title"><span>سجل عمليات المنصة ({audit.length})</span></div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>التاريخ</th><th>المدير</th><th>العملية</th><th>الكيان</th><th>التفاصيل</th><th>IP</th></tr>
                </thead>
                <tbody>
                  {audit.map((row) => (
                    <tr key={row.auditId} data-testid="audit-row">
                      <td className="text-xs whitespace-nowrap">{formatDateTime(row.createdAt, undefined, true)}</td>
                      <td className="font-semibold">{row.userFullName ?? row.userName ?? '—'}</td>
                      <td><span className="badge bg-slate-100 text-slate-600">{row.action}</span></td>
                      <td className="text-xs">{row.entity} {row.entityId ? `#${row.entityId}` : ''}</td>
                      <td className="text-xs text-slate-500">{row.details ?? '—'}</td>
                      <td dir="ltr" className="text-xs text-slate-400">{row.ip ?? '—'}</td>
                    </tr>
                  ))}
                  {audit.length === 0 && (
                    <tr><td colSpan={6} className="text-center text-slate-400 py-8">لا توجد عمليات</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Password */}
        <form className="card p-4 space-y-3 max-w-md" onSubmit={changePassword}>
          <h2 className="font-bold text-slate-800">كلمة مرور مدير المنصة</h2>
          <div>
            <label className="label" htmlFor="currentPassword">كلمة المرور الحالية</label>
            <input
              id="currentPassword"
              name="currentPassword"
              type="password"
              className="input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              dir="ltr"
            />
          </div>
          <div>
            <label className="label" htmlFor="newPassword">كلمة المرور الجديدة</label>
            <input
              id="newPassword"
              name="newPassword"
              type="password"
              className="input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              dir="ltr"
            />
          </div>
          {passwordError && <p className="text-sm text-rose-600" data-testid="password-error">{passwordError}</p>}
          {passwordMessage && <p className="text-sm text-emerald-600" data-testid="password-message">{passwordMessage}</p>}
          <button className="btn-primary" disabled={busy} data-testid="save-password">تغيير كلمة المرور</button>
        </form>
      </main>

      {/* Delete confirmation */}
      {deleting && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="card p-5 w-full max-w-md space-y-3">
            <h2 className="font-extrabold text-rose-700">حذف «{deleting.name}» نهائيًا</h2>
            <p className="text-sm text-slate-600 leading-6">
              سيُحذف مخطط قاعدة البيانات <span dir="ltr" className="font-mono">{deleting.schemaName}</span> بكل
              بيانات الشركة (الفواتير، الأصناف، الأصناف المخزنية…) ولا يمكن التراجع.
            </p>
            <div>
              <label className="label" htmlFor="deleteConfirm">
                اكتب كود الشركة <span dir="ltr" className="font-mono">{deleting.code}</span> للتأكيد
              </label>
              <input
                id="deleteConfirm"
                name="deleteConfirm"
                className="input"
                value={deleteCode}
                onChange={(e) => setDeleteCode(e.target.value)}
                dir="ltr"
                autoComplete="off"
              />
            </div>
            {deleteError && <p className="text-sm text-rose-600" data-testid="delete-error">{deleteError}</p>}
            <div className="flex items-center gap-2">
              <button
                className="btn-danger flex-1"
                disabled={busy}
                onClick={confirmDelete}
                data-testid="confirm-delete"
              >
                {busy ? 'جارٍ الحذف…' : 'حذف نهائي'}
              </button>
              <button className="btn-soft" onClick={() => setDeleting(null)} data-testid="cancel-delete">إلغاء</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
