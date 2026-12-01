'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { apiFetch } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function BackupPage() {
  const router = useRouter();
  const { can } = useSession();
  const canRestore = can('admin.restore_backup');
  const [file, setFile] = useState<any>(null);
  const [fileName, setFileName] = useState('');
  const [ack, setAck] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function download() {
    setError(''); setBusy(true);
    try {
      const res = await apiFetch<any>('/admin/backup');
      const json = JSON.stringify(res, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const now = new Date();
      const stamp = `${now.toISOString().slice(0, 10)}-${now.toTimeString().slice(0, 5).replace(':', '')}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `backup-${stamp}.json`; a.click();
      URL.revokeObjectURL(url);
      setLastBackup(`backup-${stamp}.json`);
      setMessage('تم تنزيل النسخة الاحتياطية');
    } catch (e: any) { setError(e?.message ?? 'تعذّر إنشاء النسخة الاحتياطية'); }
    finally { setBusy(false); }
  }

  function onFile(f?: File) {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith('.json')) { setError('الملف يجب أن يكون JSON'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (!data || typeof data !== 'object') throw new Error('ملف غير صالح');
        setFile(data);
        setFileName(f.name);
        setError('');
      } catch { setError('تعذّت قراءة ملف النسخة الاحتياطية'); setFile(null); }
    };
    reader.readAsText(f);
  }

  async function restore() {
    if (!file || !ack || confirm !== 'RESTORE' || !canRestore) return;
    setBusy(true); setError('');
    try {
      await apiFetch('/admin/restore', { method: 'POST', body: { backup: file, confirm: 'RESTORE' } });
      setMessage('تمت الاستعادة بنجاح');
      router.push('/');
    } catch (e: any) { setError(e?.message ?? 'تعذّت الاستعادة'); }
    finally { setBusy(false); }
  }

  return (
    <AppShell title="النسخ الاحتياطي والاستعادة">
      <div className="space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        {message && <p className="text-sm text-emerald-600">{message}</p>}
        <div className="card p-4 space-y-3">
          <h2 className="font-bold">إنشاء نسخة احتياطية</h2>
          <p className="text-sm opacity-70">آخر تنزيل: {lastBackup ?? '—'}</p>
          <button className="btn" onClick={download} disabled={busy}>{busy ? 'جارٍ…' : 'إنشاء نسخة احتياطية'}</button>
        </div>
        <div className="card p-4 space-y-3 border-rose-200">
          <h2 className="font-bold text-rose-600">استعادة — منطقة خطرة</h2>
          <div
            className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files?.[0]); }}
          >
            <input ref={inputRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
            <p>{fileName || 'اسحب ملف JSON هنا أو اضغط للاختيار'}</p>
          </div>
          {file && <div className="text-sm">تم تحميل الملف — الحجم: {JSON.stringify(file).length} حرف · المفتاحات: {Object.keys(file).slice(0, 12).join(', ')}</div>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> أفهم أن هذا سيحذف كل البيانات الحالية</label>
          <label className="block"><span className="text-sm">اكتب RESTORE للتأكيد</span><input className="input w-full" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="اكتب RESTORE للتأكيد" /></label>
          <button className="btn" disabled={!file || !ack || confirm !== 'RESTORE' || !canRestore || busy} onClick={restore}>استعادة</button>
          {!canRestore && <p className="text-sm text-rose-600">ليست لديك صلاحية الاستعادة</p>}
        </div>
      </div>
    </AppShell>
  );
}
