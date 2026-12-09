'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api';
import { useSession } from '@/lib/session';

/**
 * Self-registration — a visitor creates their own company.
 *
 * The API provisions an isolated schema, creates the administrator and signs
 * them in, so the company code is shown once (big, copyable) and the visitor
 * continues straight into their own ERP.
 */
export default function RegisterPage() {
  const router = useRouter();
  const { adopt } = useSession();
  const [companyName, setCompanyName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ companyCode: string; companyName: string; trialEndsAt?: string | null } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = await apiFetch<any>('/auth/register', {
        method: 'POST',
        body: {
          companyName: companyName.trim(),
          ownerName: ownerName.trim(),
          userName: userName.trim(),
          password,
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
        },
      });
      // The new administrator is already signed in — keep the session.
      adopt(result, result.activeBranchId);
      setCreated({
        companyCode: result.companyCode,
        companyName: result.companyName,
        trialEndsAt: result.trialEndsAt,
      });
    } catch (err: any) {
      setError(err?.message ?? 'تعذر إنشاء الشركة — حاول مرة أخرى');
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 via-brand-950 to-slate-900 p-4">
        <div className="w-full max-w-lg">
          <div className="text-center mb-6">
            <div className="text-3xl font-extrabold text-white">واصل <span className="text-brand-400">ERP</span></div>
            <p className="text-slate-400 text-sm mt-1">تم إنشاء شركتك بنجاح</p>
          </div>

          <div className="card p-6 space-y-5 text-center">
            <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} className="w-7 h-7">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
              </svg>
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-slate-800">شركة «{created.companyName}» جاهزة</h1>
              <p className="text-sm text-slate-600 mt-1">
                كل بيانات شركتك في مساحة معزولة تمامًا — لا تراها أي شركة أخرى.
              </p>
            </div>

            <div className="rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/60 p-4">
              <div className="text-xs font-semibold text-slate-600">كود الشركة — ستحتاجه للدخول</div>
              <div
                className="text-4xl font-extrabold tracking-[0.3em] text-brand-800 mt-1 select-all"
                dir="ltr"
                data-testid="company-code"
              >
                {created.companyCode}
              </div>
              <p className="text-xs text-slate-500 mt-2">
                احفظه الآن — سيظهر معك في كل مرة تدخل فيها إلى نظامك.
              </p>
            </div>

            {created.trialEndsAt && (
              <p className="text-xs text-slate-500">
                الفترة التجريبية حتى <span dir="ltr">{created.trialEndsAt}</span> — لا يوجد أي قفل تلقائي.
              </p>
            )}

            <button
              className="btn-primary w-full"
              onClick={() => router.push('/')}
              data-testid="enter-erp"
            >
              ادخل إلى نظامك الآن
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 via-brand-950 to-slate-900 p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="text-3xl font-extrabold text-white">واصل <span className="text-brand-400">ERP</span></div>
          <p className="text-slate-400 text-sm mt-1">أنشئ شركتك وابدأ البيع في دقيقة</p>
        </div>

        <div className="card p-6">
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="label" htmlFor="companyName">اسم الشركة</label>
              <input
                id="companyName"
                name="companyName"
                className="input"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="مثال: شركة النور للتجارة"
                required
                minLength={2}
                maxLength={200}
                data-testid="company-name"
              />
            </div>
            <div>
              <label className="label" htmlFor="ownerName">اسم المالك</label>
              <input
                id="ownerName"
                name="ownerName"
                className="input"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="مثال: أحمد النور"
                required
                minLength={2}
                maxLength={200}
                data-testid="owner-name"
              />
            </div>
            <div>
              <label className="label" htmlFor="userName">اسم المستخدم</label>
              <input
                id="userName"
                name="userName"
                className="input"
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="username"
                required
                minLength={3}
                maxLength={64}
                pattern="[A-Za-z0-9._\-]{3,64}"
                autoComplete="username"
                dir="ltr"
                data-testid="user-name"
              />
              <p className="text-xs text-slate-500 mt-1">حروف إنجليزية وأرقام فقط (3 أحرف على الأقل).</p>
            </div>
            <div>
              <label className="label" htmlFor="password">كلمة المرور</label>
              <input
                id="password"
                name="password"
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
                dir="ltr"
                data-testid="password"
              />
              <p className="text-xs text-slate-500 mt-1">8 أحرف على الأقل.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="phone">رقم الهاتف (اختياري)</label>
                <input
                  id="phone"
                  name="phone"
                  className="input"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  maxLength={40}
                  dir="ltr"
                  data-testid="phone"
                />
              </div>
              <div>
                <label className="label" htmlFor="email">البريد الإلكتروني (اختياري)</label>
                <input
                  id="email"
                  name="email"
                  className="input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={200}
                  dir="ltr"
                  data-testid="email"
                />
              </div>
            </div>

            {error && (
              <div
                className="rounded-xl bg-rose-50 text-rose-700 text-sm px-4 py-3 border border-rose-200"
                data-testid="register-error"
              >
                {error}
              </div>
            )}

            <button className="btn-primary w-full" disabled={busy} data-testid="submit-register">
              {busy ? 'جارٍ إنشاء شركتك…' : 'إنشاء الشركة'}
            </button>
          </form>
        </div>

        <p className="text-center text-xs text-slate-500 mt-5">
          لديك حساب بالفعل؟{' '}
          <a href="/login/" className="text-brand-300 hover:text-brand-200 font-semibold" data-testid="login-link">
            سجّل الدخول
          </a>
        </p>
      </div>
    </div>
  );
}
