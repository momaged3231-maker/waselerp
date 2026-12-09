'use client';

import Link from 'next/link';

/**
 * The public landing page — the door a visitor comes through.
 *
 * It is deliberately server-rendered-free of data: no API call, no session,
 * no database. Everything here is static so it loads instantly and works even
 * when the API is busy provisioning somebody else's company.
 */

const FEATURES: { title: string; body: string; icon: React.ReactNode }[] = [
  {
    title: 'نقطة بيع سريعة',
    body: 'سلة وباركود وطباعة إيصال — البيع في ثوانٍ حتى في وقت الذروة.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.281m5.94 2.28l-2.28 5.941" />
    ),
  },
  {
    title: 'مخزون لحظي',
    body: 'كل حركة بضاعة تُسجَّل في دفتر المخزون — لا تضيع ولا تنسَ.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0l-3-3m3 3l3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
    ),
  },
  {
    title: 'محاسبة متوازنة',
    body: 'قيود مزدوجة تُرحَّل تلقائيًا مع كل فاتورة — ميزان وأرباح وخسائر لحظية.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3v11.25A2.25 2.25 0 006 16.5h2.25M3.75 3h-1.5m1.5 0h16.5m0 0h1.5m-1.5 0v11.25A2.25 2.25 0 0118 16.5h-2.25m-7.5 0h7.5m-7.5 0l-1 3m8.5-3l1 3m0 0l.5 1.5m-.5-1.5h-9.5m0 0l-.5 1.5M9 11.25v1.5M12 9v3.75m3-6v6" />
    ),
  },
  {
    title: 'فروع ومخازن',
    body: 'تحويل بين الفروع، جرد، أذون مخزن — كل فرع يرى رصيده فقط.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 21h16.5M4.5 3h15M5.25 3v18m13.5-18v18M9 6.75h1.5m-1.5 3h1.5m-1.5 3h1.5m3-6H15m-1.5 3H15m-1.5 3H15M9 21v-3.375c0-.621.504-1.125 1.125-1.125h3.75c.621 0 1.125.504 1.125 1.125V21" />
    ),
  },
  {
    title: 'تقارير جاهزة',
    body: 'مبيعات وأرباح ومخزون وأعمار ديون — تُصدَّر Excel بضغطة.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
    ),
  },
  {
    title: 'عزل كامل لكل شركة',
    body: 'بياناتك في مخطط مستقل تمامًا — لا شركة ترى بيانات شركة أخرى.',
    icon: (
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
    ),
  },
];

export default function LandingPage() {
  return (
    <main className="min-h-screen bg-surface text-ink" dir="rtl">
      {/* ---------------------------------------------------------- header */}
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="text-xl font-extrabold">
            واصل <span className="text-brand-600">ERP</span>
          </div>
          <nav className="flex items-center gap-2">
            <Link href="/login/" className="btn-soft" data-testid="landing-login">
              تسجيل الدخول
            </Link>
            <Link href="/register/" className="btn-primary" data-testid="landing-register">
              ابدأ مجانًا
            </Link>
          </nav>
        </div>
      </header>

      {/* ------------------------------------------------------------- hero */}
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 -z-10 bg-gradient-to-br from-brand-950 via-navy-900 to-navy-950" />
        <div className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
          <div className="max-w-3xl">
            <span className="inline-flex items-center gap-2 rounded-full bg-brand-400/15 px-3 py-1 text-xs font-semibold text-brand-300 ring-1 ring-brand-400/30">
              جاهز خلال دقيقة — بلا تثبيت ولا انتظار
            </span>
            <h1 className="mt-5 text-4xl font-extrabold leading-tight text-white sm:text-5xl">
              نظام إدارة متكامل لشركتك
              <span className="block text-brand-400">مبيعات · مخزون · محاسبة · فروع</span>
            </h1>
            <p className="mt-5 text-lg leading-relaxed text-slate-300">
              أنشئ حسابك الآن واحصل على نظامerp كامل: نقطة بيع، إدارة مخزون، محاسبة
              متوازنة، وتقارير لحظية — ببياناتك معزولة تمامًا عن أي شركة أخرى.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/register/" className="btn-primary px-6 py-3 text-base" data-testid="hero-register">
                أنشئ شركتك الآن
              </Link>
              <Link
                href="/login/"
                className="rounded-xl border border-white/25 px-6 py-3 text-base font-semibold text-white transition hover:bg-white/10"
                data-testid="hero-login"
              >
                لديّ حساب بالفعل
              </Link>
            </div>

            <p className="mt-6 text-sm text-slate-400">
              بلا بطاقة بنكية · بلا خطة · تبدأ تجريبيًا وتبقى نظامك ملكك.
            </p>
          </div>
        </div>
      </section>

      {/* --------------------------------------------------------- features */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <div className="text-center">
          <h2 className="text-3xl font-extrabold">كل ما تحتاجه في مكان واحد</h2>
          <p className="mt-2 text-ink-soft">
            وحدات جاهزة تعمل معًا — من أول فاتورة حتى آخر قيد محاسبي.
          </p>
        </div>

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => (
            <article
              key={feature.title}
              className="card p-5 transition hover:shadow-lift"
              data-testid="landing-feature"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  className="h-6 w-6"
                >
                  {feature.icon}
                </svg>
              </div>
              <h3 className="mt-4 text-lg font-bold">{feature.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{feature.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------------------- steps */}
      <section className="border-y border-line bg-white/60 dark:bg-navy-900/40">
        <div className="mx-auto max-w-6xl px-4 py-16">
          <h2 className="text-center text-3xl font-extrabold">ثلاث خطوات وتبدأ</h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {[
              { n: '١', title: 'أنشئ حسابك', body: 'اسم الشركة واسمك وكلمة مرور — لا شيء غير ذلك.' },
              { n: '٢', title: 'احصل على كود شركتك', body: 'كود فريد يظهر لك مباشرة بعد التسجيل — احفظه.' },
              { n: '٣', title: 'ابدأ البيع', body: 'ادخل نظامك مباشرة — نقطة البيع والمخزون جاهزان.' },
            ].map((step) => (
              <li key={step.n} className="card p-6">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-brand-600 text-lg font-extrabold text-white">
                  {step.n}
                </div>
                <h3 className="mt-4 text-lg font-bold">{step.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* -------------------------------------------------------------- cta */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <div className="card overflow-hidden p-8 text-center sm:p-12">
          <h2 className="text-3xl font-extrabold">جاهز تبدأ؟</h2>
          <p className="mx-auto mt-3 max-w-xl text-ink-soft">
            سجّل في أقل من دقيقة واحصل على نظام كامل جاهز للعمل — مع كود شركتك الخاص.
          </p>
          <Link href="/register/" className="btn-primary mt-7 px-8 py-3 text-base" data-testid="cta-register">
            إنشاء حساب مجاني
          </Link>
        </div>
      </section>

      <footer className="border-t border-line py-8">
        <div className="mx-auto max-w-6xl px-4 text-center text-sm text-ink-soft">
          واصل ERP — نظام إدارة المبيعات والمخزون والمحاسبة
        </div>
      </footer>
    </main>
  );
}
