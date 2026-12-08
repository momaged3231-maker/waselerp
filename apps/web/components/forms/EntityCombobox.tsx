'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';

/**
 * Type-ahead selector for parties / items that works on a fresh database.
 *
 * A plain <select> is stuck at "— اختر —" when there are no rows yet, so the
 * operator cannot create the first supplier / item / customer. This field
 * lets them type a name, pick a suggestion, or create the entity explicitly
 * with the "+ إنشاء" button (the entity is created through the real API).
 *
 * Props are intentionally small so it can be dropped into any form. When
 * `rows` is supplied by the parent the component still keeps its own list of
 * entities it created, so a freshly created name stays selectable.
 */
export default function EntityCombobox({
  kind,
  partyType = 1,
  value,
  onChange,
  testid,
  placeholder,
  rows: rowsProp,
  costPrice = 0,
  sellPrice = 0,
}: {
  kind: 'parties' | 'items';
  partyType?: number;
  value: number;
  onChange: (id: number, name: string) => void;
  testid: string;
  placeholder?: string;
  rows?: any[];
  costPrice?: number;
  sellPrice?: number;
}) {
  const [own, setOwn] = useState<any[]>([]);
  const [added, setAdded] = useState<any[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState('');

  const rows = useMemo(() => [...(rowsProp ?? own), ...added], [rowsProp, own, added]);

  useEffect(() => {
    if (rowsProp) return;
    const url = kind === 'parties' ? `/parties?type=${partyType}&pageSize=500` : '/items?pageSize=500';
    let alive = true;
    apiFetch<any>(url)
      .then((r) => { if (alive) setOwn(Array.isArray(r) ? r : (r?.items ?? r?.rows ?? [])); })
      .catch(() => { if (alive) setOwn([]); });
    return () => { alive = false; };
  }, [kind, partyType, rowsProp]);

  // Reflect an externally chosen id (e.g. linked receipt) back into the box.
  // Only react to an actual id change — otherwise a freshly typed name would
  // be wiped on every render (rows is a derived array).
  const lastValue = useRef(0);
  useEffect(() => {
    if (value === lastValue.current) return;
    lastValue.current = value;
    if (!value) { setText(''); return; }
    const found = rows.find((r) => Number(r.partyId ?? r.itemId) === Number(value));
    if (found) setText(String(found.name ?? ''));
  }, [value, rows]);

  const q = text.trim();
  const exact = rows.some((r) => String(r.name ?? '').trim() === q);
  const suggestions = q && !value
    ? rows.filter((r) => String(r.name ?? '').includes(q) || String(r.code ?? '').includes(q)).slice(0, 6)
    : [];

  async function create() {
    const name = text.trim();
    if (!name || busy) return;
    setBusy(true); setError(''); setCreated('');
    try {
      let result: any;
      if (kind === 'parties') {
        result = await apiFetch<any>('/parties', { method: 'POST', body: { name, partyType } });
      } else {
        try {
          result = await apiFetch<any>('/items', {
            method: 'POST',
            body: { code: '', name, baseUnitId: 1, costPrice, sellPrice },
          });
        } catch {
          result = await apiFetch<any>('/items', {
            method: 'POST',
            body: { code: `NEW-${Date.now()}`, name, baseUnitId: 1, costPrice, sellPrice },
          });
        }
      }
      const id = Number(result.partyId ?? result.itemId);
      setAdded((list) => [...list, {
        name,
        code: result.code ?? '',
        partyId: kind === 'parties' ? id : undefined,
        itemId: kind === 'items' ? id : undefined,
      }]);
      onChange(id, name);
      setCreated(`تم إنشاء ${kind === 'parties' ? (partyType === 2 ? 'المورد' : 'العميل') : 'الصنف'} «${name}»`);
    } catch (e: any) {
      setError(e?.message ?? 'تعذّر الإنشاء — تحقق من الصلاحية وصحة البيانات');
    } finally {
      setBusy(false);
    }
  }

  const label = kind === 'parties' ? (partyType === 2 ? 'مورد' : 'عميل') : 'صنف';

  return (
    <div className="relative">
      <input
        className="input w-full"
        dir="auto"
        data-testid={`${testid}-input`}
        value={text}
        placeholder={placeholder ?? `اكتب اسم ${label} أو الكود…`}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          setCreated('');
          setError('');
          if (value) {
            // The id is being dropped because the operator typed again — keep
            // what they typed instead of letting the sync effect clear it.
            lastValue.current = 0;
            onChange(0, '');
          } else if (!next) onChange(0, '');
        }}
      />
      {suggestions.length > 0 && (
        <div className="absolute z-20 w-full bg-white border border-slate-200 rounded-lg shadow-lg mt-1" data-testid={`${testid}-suggestions`}>
          {suggestions.map((r) => {
            const id = Number(r.partyId ?? r.itemId);
            return (
              <button
                key={id}
                type="button"
                className="block w-full text-right px-3 py-2 text-sm hover:bg-slate-50"
                data-testid={`${testid}-option-${id}`}
                onClick={() => { onChange(id, String(r.name)); setText(String(r.name)); setCreated(''); }}
              >
                {r.name} <span className="text-slate-400 text-xs">{r.code}</span>
              </button>
            );
          })}
        </div>
      )}
      {q && !exact && !value && (
        <button
          type="button"
          className="text-[11px] text-emerald-700 mt-1"
          data-testid={`${testid}-create`}
          disabled={busy}
          onClick={() => void create()}
        >
          {busy ? 'جارٍ الإنشاء…' : `+ إنشاء ${label} «${q}»`}
        </button>
      )}
      {created && <p className="text-[11px] text-emerald-600" data-testid={`${testid}-created`}>{created}</p>}
      {error && <p className="text-[11px] text-rose-600" data-testid={`${testid}-error`}>{error}</p>}
    </div>
  );
}
