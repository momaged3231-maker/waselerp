'use client';

import { ShippingSetupScreen } from '@/components/GapForms';

import { useEffect, useRef, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch } from '@/lib/api';
import DeleteButton from '@/components/DeleteButton';
import Link from 'next/link';
import ItemsScreen from '@/components/screens/ItemsScreen';
import PartiesScreen from '@/components/screens/PartiesScreen';
import BranchesScreen from '@/components/screens/BranchesScreen';
import CurrenciesScreen from '@/components/screens/CurrenciesScreen';
import BankAccountsScreen from '@/components/screens/BankAccountsScreen';
import CompanyScreen from '@/components/screens/CompanyScreen';
import BanksScreen from '@/components/screens/BanksScreen';
import ColorsScreen from '@/components/screens/ColorsScreen';
import SizesScreen from '@/components/screens/SizesScreen';
import GovernoratesScreen from '@/components/screens/GovernoratesScreen';

type DefinitionKey =
  | 'branches' | 'warehouses' | 'units' | 'colors' | 'sizes'
  | 'categories' | 'custom-groups' | 'items' | 'parties' | 'vendors' | 'reps'
  | 'currencies' | 'banks' | 'bank-accounts' | 'countries' | 'governorates' | 'cities' | 'shipping' | 'company';

const NAV: { key: DefinitionKey; label: string }[] = [
  { key: 'branches', label: 'تعريف الفروع' },
  { key: 'warehouses', label: 'تعريف مخزن' },
  { key: 'units', label: 'تعريف الوحدات' },
  { key: 'colors', label: 'تعريف ألوان' },
  { key: 'sizes', label: 'تعريف مقاسات' },
  { key: 'categories', label: 'تعريف فئات الأصناف' },
  { key: 'custom-groups', label: 'تعريف فئات مخصصة' },
  { key: 'items', label: 'تعريف صنف' },
  { key: 'parties', label: 'تعريف العملاء' },
  { key: 'vendors', label: 'تعريف الموردين' },
  { key: 'reps', label: 'تعريف المندوبين' },
  { key: 'currencies', label: 'أسعار العملات' },
  { key: 'banks', label: 'تعريف البنوك' },
  { key: 'bank-accounts', label: 'الحسابات البنكية والخزائن' },
  { key: 'countries', label: 'الدول' },
  { key: 'governorates', label: 'المحافظات' },
  { key: 'cities', label: 'المدن' },
  { key: 'shipping', label: 'طرق وأسعار الشحن' },
  { key: 'company', label: 'بيانات الشركة' },
];

function MissingCard({ title, reason, alt }: { title: string; reason: string; alt?: string }) {
  return (
    <div className="card p-6 max-w-3xl">
      <div className="font-extrabold text-lg text-slate-700">{title}</div>
      <div className="text-sm text-slate-500 mt-2 leading-6">{reason}</div>
      {alt ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm px-4 py-3">البديل: {alt}</div>
      ) : null}
    </div>
  );
}

function DataTable({ columns, rows, empty, rowAction, rowTestId }: { columns: [string, string][]; rows: any[]; empty?: string; rowAction?: { screenKey: string; confirmText: (row: any) => string; onDelete: (row: any) => void; onEdit?: (row: any) => void }; rowTestId?: (row: any) => string }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{columns.map(([k, label]) => <th key={k}>{label}</th>)}{rowAction && <th>إجراءات</th>}</tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id ?? row._tmp ?? i} data-testid={rowTestId?.(row)}>
              {columns.map(([k]) => <td key={k}>{row[k] ?? '—'}</td>)}
              {rowAction && (
                <td>
                  <div className="flex gap-3 items-center">
                    {rowAction.onEdit && (
                      <button type="button" className="text-brand-700 text-xs font-semibold hover:underline cursor-pointer"
                        data-testid={`edit-${row.categoryId ?? row.id ?? i}`}
                        onClick={() => rowAction.onEdit?.(row)}>تعديل</button>
                    )}
                    <DeleteButton
                      screenKey={rowAction.screenKey}
                      confirmText={rowAction.confirmText(row)}
                      onDelete={() => rowAction.onDelete(row)}
                      data-testid={`delete-${row.categoryId ?? row.id ?? i}`}
                    />
                  </div>
                </td>
              )}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={columns.length + (rowAction ? 1 : 0)} className="text-center text-slate-400 py-6">{empty ?? 'لا توجد بيانات'}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default function DefinitionsPage() {
  // Deep link: /definitions?tab=parties opens the tab directly. Read at first
  // render rather than in an effect: an effect runs after the first load, so
  // the default tab's request was already in flight and could land after the
  // deep-linked tab's.
  const [key, setKey] = useState<DefinitionKey>(() => {
    if (typeof window === 'undefined') return 'branches';
    const wanted = new URLSearchParams(window.location.search).get('tab');
    return wanted && NAV.some((entry) => entry.key === wanted) ? (wanted as DefinitionKey) : 'branches';
  });

  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [classifications, setClassifications] = useState<any[]>([]);
  const [reps, setReps] = useState<any[]>([]);
  const [countries, setCountries] = useState<any[]>([]);
  const [cities, setCities] = useState<any[]>([]);

  const [form, setForm] = useState<any>({});
  const [expandedCats, setExpandedCats] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Only the newest load may write: switching tabs quickly used to let a
  // slower earlier response land on the tab the user had already left.
  const loadSeq = useRef(0);

  async function load() {
    const seq = ++loadSeq.current;
    setError('');
    setMessage('');
    const source: Partial<Record<DefinitionKey, { path: string; apply: (rows: any) => void }>> = {
      warehouses: { path: '/catalog/warehouses', apply: setWarehouses },
      units: { path: '/catalog/units', apply: setUnits },
      categories: { path: '/catalog/categories', apply: setCategories },
      'custom-groups': { path: '/customer-classifications', apply: setClassifications },
      reps: { path: '/sales/reps', apply: setReps },
      countries: { path: '/shipping/countries', apply: setCountries },
      cities: { path: '/shipping/cities', apply: setCities },
    };
    const fetchFor = source[key];
    if (!fetchFor) return;
    try {
      const rows = await apiFetch(fetchFor.path);
      if (seq !== loadSeq.current) return;
      fetchFor.apply(rows);
    } catch (e: any) {
      if (seq !== loadSeq.current) return;
      setError(e?.message ?? 'تعذر التحميل');
    }
  }

  useEffect(() => { load(); }, [key]);

  async function save(payload: any, path: string) {
    setError('');
    setMessage('');
    try {
      await apiFetch(path, { method: 'POST', body: payload });
      setForm({});
      await load();
      setMessage('تم الحفظ بنجاح');
    } catch (e: any) {
      setError(e?.message ?? 'تعذر الحفظ');
    }
  }

  async function saveEdit(payload: any, path: string) {
    setError('');
    setMessage('');
    try {
      await apiFetch(path, { method: 'PUT', body: payload });
      setForm({});
      await load();
      setMessage('تم التحديث بنجاح');
    } catch (e: any) {
      setError(e?.message ?? 'تعذر الحفظ');
    }
  }

  async function remove(path: string, label: string) {
    setError('');
    setMessage('');
    try {
      await apiFetch(path, { method: 'DELETE' });
      setForm({});
      await load();
      setMessage(`تم حذف «${label}»`);
    } catch (e: any) {
      setError(e?.message ?? 'تعذر الحذف');
    }
  }

  const toggleCat = (id: number) => setExpandedCats((list) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const categoryRows = () => {
    const byId = new Map(categories.map((c) => [Number(c.categoryId), c]));
    const children = new Map<number | null, any[]>();
    const childCount = new Map<number, number>();
    for (const c of categories) {
      const parent = c.parentId ? Number(c.parentId) : null;
      children.set(parent, [...(children.get(parent) ?? []), c]);
      if (parent !== null) childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
    const out: any[] = [];
    const walk = (parent: number | null, level: number) => {
      for (const c of children.get(parent) ?? []) {
        const id = Number(c.categoryId);
        const count = childCount.get(id) ?? 0;
        const expanded = expandedCats.includes(id);
        out.push({
          ...c, level,
          parentName: parent ? String(byId.get(parent)?.name ?? '—') : '—',
          displayName: level
            ? <span className="inline-flex items-center gap-2 text-slate-700"><span className="w-6 inline-block" />↳ {c.name}</span>
            : <span className="inline-flex items-center gap-2">
                {count > 0 ? (
                  <button type="button" className="w-6 h-6 rounded-md border border-slate-300 text-slate-700 text-xs flex items-center justify-center cursor-pointer hover:bg-slate-100"
                    data-testid={`cat-toggle-${id}`} aria-expanded={expanded}
                    onClick={() => toggleCat(id)} title={expanded ? 'طي الفروع' : 'عرض الفروع'}>{expanded ? '▾' : '▸'}</button>
                ) : <span className="w-6 inline-block" />}
                <span className="font-bold text-slate-800">{c.name}</span>
                {count > 0 && <span className="text-[11px] text-slate-500">({count} فرعي)</span>}
              </span>,
        });
        walk(id, level + 1);
      }
    };
    walk(null, 0);
    for (const c of categories) {
      if (!out.some((r) => Number(r.categoryId) === Number(c.categoryId))) {
        out.push({ ...c, level: 0, parentName: '—', displayName: c.name });
      }
    }
    return out;
  };

  const visibleCategoryRows = () => {
    const all = categoryRows();
    const mainIds = new Set(all.filter((r) => !r.parentId).map((r) => Number(r.categoryId)));
    return all.filter((r) => !r.parentId || expandedCats.includes(Number(r.parentId)) || !mainIds.has(Number(r.parentId)));
  };

  const renderContent = () => {
    switch (key) {
      case 'branches':
        return <BranchesScreen />;
      case 'items':
        return <ItemsScreen />;
      case 'parties':
        return <PartiesScreen fixedType={1} />;
      case 'vendors':
        return <PartiesScreen fixedType={2} />;
      case 'currencies':
        return <CurrenciesScreen />;
      case 'bank-accounts':
        return <BankAccountsScreen />;
      case 'shipping':
        return <ShippingSetupScreen />;
      case 'company':
        return <CompanyScreen />;

      case 'warehouses':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>المخازن ({warehouses.length})</span></div>
              <DataTable columns={[['code', 'الكود'], ['name', 'الاسم'], ['isDefault', 'افتراضي'], ['isActive', 'نشط']]}
                rows={warehouses} empty="لا توجد مخازن" />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">مخزن جديد</div>
              <div><label className="label">الكود</label><input className="input" value={form.code ?? ''} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
              <div><label className="label">الاسم *</label><input className="input" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <label className="flex items-center gap-2 text-sm cursor-pointer"><input type="checkbox" className="w-4 h-4 accent-brand-600" checked={!!form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} />مخزن افتراضي للفرع</label>
              <button className="btn-primary w-full" onClick={() => save({ code: form.code || null, name: form.name, isDefault: !!form.isDefault }, '/catalog/warehouses')}>إضافة</button>
              <div className="text-[11px] text-slate-400">لا يوجد تعديل/تعطيل من الواجهة (الـ API تدعم الإضافة فقط).</div>
            </div>
          </div>
        );

      case 'units':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>الوحدات ({units.length})</span></div>
              <DataTable columns={[['code', 'الكود'], ['name', 'الاسم'], ['factor', 'المعامل']]}
                rows={units} empty="لا توجد وحدات"
                rowAction={{ screenKey: 'units', confirmText: (r) => `حذف الوحدة «${r.name}» نهائيًا؟`, onDelete: (r) => remove(`/catalog/units/${r.unitId}`, r.name) }} />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">وحدة جديدة</div>
              <div><label className="label">الكود</label><input className="input" value={form.code ?? ''} onChange={(e) => setForm({ ...form, code: e.target.value })} dir="ltr" /></div>
              <div><label className="label">الاسم *</label><input className="input" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div><label className="label">المعامل (بالنسبة للأساس)</label><input className="input" type="number" step="0.0001" dir="ltr" value={form.factor ?? ''} onChange={(e) => setForm({ ...form, factor: e.target.value })} /></div>
              <button className="btn-primary w-full" onClick={() => save({ code: form.code || null, name: form.name, factor: Number(form.factor || 1) }, '/catalog/units')}>إضافة</button>
            </div>
          </div>
        );

      case 'categories':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title flex items-center justify-between">
                <span>فئات الأصناف ({categories.length})</span>
                <button type="button" className="btn-soft text-[11px] py-1" data-testid="cat-toggle-all"
                  onClick={() => setExpandedCats((list) => list.length ? [] : categories.filter((c) => !c.parentId).map((c) => Number(c.categoryId)))}>
                  {expandedCats.length ? 'طي الكل' : 'توسيع الكل'}
                </button>
              </div>
              <DataTable
                columns={[['displayName', 'الاسم'], ['parentName', 'الفئة الرئيسية'], ['itemCount', 'عدد الأصناف'], ['isActive', 'نشط']]}
                rows={visibleCategoryRows()} empty="لا توجد فئات"
                rowTestId={(r) => `cat-row-${r.categoryId}`}
                rowAction={{
                  screenKey: 'categories',
                  confirmText: (r) => `حذف الفئة «${r.name}» نهائيًا؟`,
                  onDelete: (r) => remove(`/catalog/categories/${r.categoryId}`, r.name),
                  onEdit: (r) => setForm({ id: Number(r.categoryId), code: r.code, name: r.name, parentId: r.parentId ? Number(r.parentId) : 0, isActive: r.isActive }),
                }} />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">{form.id ? 'تعديل الفئة' : 'فئة جديدة'}</div>
              <div><label className="label">الكود</label><input className="input" data-testid="cat-code" value={form.code ?? ''} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
              <div><label className="label">الاسم *</label><input className="input" data-testid="cat-name" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div><label className="label">الفئة الرئيسية (اتركها فارغة لفئة رئيسية)</label>
                <select className="input" data-testid="cat-parent" value={form.parentId ?? 0} onChange={(e) => setForm({ ...form, parentId: Number(e.target.value) })}>
                  <option value={0}>— فئة رئيسية —</option>
                  {categories.filter((c) => !c.parentId && Number(c.categoryId) !== Number(form.id)).map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>{c.name}</option>
                  ))}
                </select>
              </div>
              {form.id ? (
                <button className="btn-primary w-full" data-testid="cat-edit-save" onClick={() => saveEdit({ parentId: Number(form.parentId) || null, code: form.code || null, name: form.name, isActive: form.isActive !== false }, `/catalog/categories/${form.id}`)}>حفظ التعديل</button>
              ) : (
                <button className="btn-primary w-full" data-testid="cat-save" onClick={() => save({ parentId: Number(form.parentId) || null, code: form.code || null, name: form.name }, '/catalog/categories')}>إضافة</button>
              )}
              <div className="text-[11px] text-slate-400">الحذف مباشر من الجدول (زر «حذف») وكمان من الإعدادات تقدر توقفه لكل شاشة — والباك-إند بيرفض الحذف لو كانت الفئة مستخدمة في أصناف أو قيود.</div>
            </div>
          </div>
        );

      case 'custom-groups':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>فئات مخصصة للعملاء ({classifications.length})</span></div>
              <DataTable columns={[['name', 'الاسم'], ['discountPct', 'خصم %'], ['creditLimit', 'حد ائتمان'], ['graceDays', 'فترة سماح']]}
                rows={classifications} empty="لا توجد فئات"
                rowAction={{ screenKey: 'customerClassifications', confirmText: (r) => `حذف «${r.name}» نهائيًا؟`, onDelete: (r) => remove(`/customer-classifications/${r.id ?? r.classificationId}`, r.name) }} />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">{form.id ? 'تعديل الفئة' : 'فئة جديدة'}</div>
              <div><label className="label">الاسم *</label><input className="input" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="grid grid-cols-3 gap-2">
                <div><label className="label">خصم %</label><input className="input" type="number" dir="ltr" value={form.discountPct ?? ''} onChange={(e) => setForm({ ...form, discountPct: e.target.value })} /></div>
                <div><label className="label">حد ائتمان</label><input className="input" type="number" step="0.01" dir="ltr" value={form.creditLimit ?? ''} onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} /></div>
                <div><label className="label">فترة سماح (يوم)</label><input className="input" type="number" dir="ltr" value={form.graceDays ?? ''} onChange={(e) => setForm({ ...form, graceDays: e.target.value })} /></div>
              </div>
              {form.id ? (
                <button className="btn-primary w-full" onClick={() => saveEdit({ name: form.name, discountPct: Number(form.discountPct || 0), creditLimit: Number(form.creditLimit || 0), graceDays: Number(form.graceDays || 0) }, `/customer-classifications/${form.id}`)}>حفظ التعديل</button>
              ) : (
                <button className="btn-primary w-full" onClick={() => save({ name: form.name, discountPct: Number(form.discountPct || 0), creditLimit: Number(form.creditLimit || 0), graceDays: Number(form.graceDays || 0) }, '/customer-classifications')}>إضافة</button>
              )}
              <div className="flex flex-wrap gap-1">
                {classifications.map((c) => (
                  <button key={c.id ?? c.groupId ?? c.classificationId} className="btn-soft text-[11px] py-0.5" onClick={() => setForm({ id: c.id ?? c.groupId ?? c.classificationId, name: c.name, discountPct: c.discountPct, creditLimit: c.creditLimit, graceDays: c.graceDays })}>{c.name}</button>
                ))}
              </div>
            </div>
          </div>
        );

      case 'reps':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>المندوبين ({reps.length})</span></div>
              <DataTable columns={[['userName', 'المستخدم'], ['fullName', 'الاسم'], ['commissionPct', 'عمولة %']]}
                rows={reps} empty="لا يوجد مندوبون نشطون" />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">إضافة مندوب</div>
              <div className="text-sm text-slate-500">المندوب = مستخدم بدور «مندوب مبيعات» وحالة نشطة. أضف المستخدم أولاً من شاشة الإعدادات مع تفعيل «مندوب» ✅، ثم سيظهر هنا تلقائيًا.</div>
              <Link href="/settings" className="btn-primary w-full">فتح شاشة الإعدادات لإضافة مندوب</Link>
            </div>
          </div>
        );

      case 'countries':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>الدول ({countries.length})</span></div>
              <DataTable columns={[['code', 'الكود'], ['name', 'الاسم'], ['nameEn', 'الاسم الإنجليزي']]}
                rows={countries} empty="لا توجد دول" />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">دولة جديدة</div>
              <div className="grid grid-cols-2 gap-2">
                <div><label className="label">الكود</label><input className="input" dir="ltr" value={form.code ?? ''} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="EG" /></div>
                <div><label className="label">الاسم</label><input className="input" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              </div>
              <div><label className="label">الاسم الإنجليزي</label><input className="input" dir="ltr" value={form.nameEn ?? ''} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></div>
              <button className="btn-primary w-full" onClick={() => save({ code: form.code, name: form.name, nameEn: form.nameEn || null }, '/shipping/countries')}>إضافة</button>
            </div>
          </div>
        );

      case 'cities':
        return (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card lg:col-span-2">
              <div className="card-title"><span>المدن ({cities.length})</span></div>
              <DataTable columns={[['name', 'اسم المدينة'], ['cityNameAr', 'الاسم الإنجليزي'], ['countryId', 'الدولة (id)']]}
                rows={cities} empty="لا توجد مدن" />
            </div>
            <div className="card p-5 space-y-3 h-fit">
              <div className="font-bold">مدينة جديدة</div>
              <div><label className="label">الدولة (id)</label><input className="input" type="number" dir="ltr" value={form.countryId ?? ''} onChange={(e) => setForm({ ...form, countryId: e.target.value })} /></div>
              <div><label className="label">اسم المدينة</label><input className="input" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div><label className="label">الاسم الإنجليزي</label><input className="input" dir="ltr" value={form.nameEn ?? ''} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></div>
              <button className="btn-primary w-full" onClick={() => save({ countryId: Number(form.countryId), name: form.name, nameEn: form.nameEn || null }, '/shipping/cities')}>إضافة</button>
            </div>
          </div>
        );

      case 'colors':
        return <ColorsScreen />;
      case 'sizes':
        return <SizesScreen />;
      case 'governorates':
        return <GovernoratesScreen />;
      case 'banks':
        return <BanksScreen />;
      default:
        return <MissingCard title="قسم غير مكتمل" reason="هذي القيمة غير معرّفة." />;
    }
  };

  return (
    <AppShell title="البيانات الأساسية">
      <div className="flex gap-2 mb-4 flex-wrap">
        {NAV.map((item) => (
          <button
            key={item.key}
            onClick={() => { setKey(item.key); setError(''); setMessage(''); setForm({}); }}
            className={key === item.key ? 'btn-primary' : 'btn-soft'}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && <div className="card p-4 border-rose-200 bg-rose-50 text-rose-700 text-sm mb-3" data-testid="definitions-error">{error}</div>}
      {message && <div className="card p-4 border-emerald-200 bg-emerald-50 text-emerald-700 text-sm mb-3" data-testid="definitions-message">{message}</div>}
      {renderContent()}
    </AppShell>
  );
}
