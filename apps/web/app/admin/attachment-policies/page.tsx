'use client';

import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { apiFetch, formatDate } from '@/lib/api';
import { useSession } from '@/lib/session';

type Policy = { entityType: string; maxSizeMb: number; maxCountPerEntity: number; updatedAt: string };

const LABELS: Record<string, string> = {
  invoice: 'فاتورة', party: 'عميل/مورد', item: 'صنف',
  purchase_order: 'أمر شراء', purchase_receipt: 'محضر استلام', voucher: 'سند',
};

export default function AttachmentPoliciesPage() {
  const { can } = useSession();
  const canManage = can('admin.manage_attachments');
  const [rows, setRows] = useState<Policy[]>([]);
  const [edit, setEdit] = useState<Policy | null>(null);
  const [form, setForm] = useState({ maxSizeMb: '10', maxCountPerEntity: '5' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<any>('/admin/attachment-policies');
    setRows(Array.isArray(res) ? res : (res?.items ?? []));
  }, []);

  useEffect(() => { load().catch((e) => setError(e?.message ?? 'تعذّر تحميل السياسات')); }, [load]);

  async function save() {
    if (!edit) return;
    setError(''); setMessage('');
    try {
      await apiFetch(`/admin/attachment-policies/${edit.entityType}`, {
        method: 'PUT', body: { maxSizeMb: Number(form.maxSizeMb), maxCountPerEntity: Number(form.maxCountPerEntity) },
      });
      setEdit(null); setMessage('تم حفظ السياسة'); await load();
    } catch (e: any) { setError(e?.message ?? 'تعذّر الحفظ'); }
  }

  return (
    <AppShell title="سياسات المرفقات">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 overflow-x-auto">
          <table className="table w-full"><thead><tr>
            <th>الكيان</th><th>الحد الأقصى (MB)</th><th>عدد المرفقات</th><th>آخر تحديث</th><th>إجراءات</th>
          </tr></thead><tbody>
            {rows.map((r) => <tr key={r.entityType}>
              <td>{LABELS[r.entityType] ?? r.entityType}</td><td className="font-num">{r.maxSizeMb}</td>
              <td className="font-num">{r.maxCountPerEntity}</td><td>{r.updatedAt ? formatDate(String(r.updatedAt).slice(0, 10)) : '—'}</td>
              <td>{canManage && <button className="btn" onClick={() => { setEdit(r); setForm({ maxSizeMb: String(r.maxSizeMb), maxCountPerEntity: String(r.maxCountPerEntity) }); }}>تعديل</button>}</td>
            </tr>)}
          </tbody></table>
          {rows.length === 0 && <p className="text-sm opacity-70 mt-2">لا توجد سياسات</p>}
        </div>
      </div>
      {edit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="card p-4 w-full max-w-md space-y-3">
            <h2 className="font-bold">تعديل سياسة: {LABELS[edit.entityType] ?? edit.entityType}</h2>
            <label className="block"><span className="text-sm">الحد الأقصى (1-100 MB)</span><input type="number" min={1} max={100} className="input w-full" value={form.maxSizeMb} onChange={(e) => setForm({ ...form, maxSizeMb: e.target.value })} /></label>
            <label className="block"><span className="text-sm">عدد المرفقات (1-1000)</span><input type="number" min={1} max={1000} className="input w-full" value={form.maxCountPerEntity} onChange={(e) => setForm({ ...form, maxCountPerEntity: e.target.value })} /></label>
            <div className="flex gap-2 justify-end">
              <button className="btn" onClick={() => setEdit(null)}>إلغاء</button>
              <button className="btn" onClick={save}>حفظ</button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
