'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { DecodeHintType } from '@zxing/library';

/** Common retail barcode formats; retried without formats if the browser rejects the list. */
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

function beep(freq: number) {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => ctx.close().catch(() => {});
  } catch {}
}

/**
 * كاميرا مسح الباركود — ميزة جديدة لنقطة البيع.
 * كل مسح ناجح يبحث عن الصنف بالباركود (GET /items/lookup) ويضيفه للسلة عبر نفس
 * مسار الإضافة اليدوي (addItem)، فيزيدت الكمية تلقائياً لو تم مسح نفس الصنف مرتين.
 * المتصفحات غير الداعمة (Firefox / Safari القديم) تحصل على إدخال يدوي واضح.
 */
export default function BarcodeScannerModal({ onClose, onItem }: {
  onClose: () => void;
  onItem: (item: any) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<any>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [supported, setSupported] = useState(true);
  const [cameraError, setCameraError] = useState('');
  const [manual, setManual] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function lookup(code: string) {
    const rows = await apiFetch<any[]>(`/items/lookup?code=${encodeURIComponent(code)}`);
    const row = (rows ?? []).find((r: any) => r.code === code || r.barcode === code
      || Array.isArray(r.barcodes) && r.barcodes.includes(code)) ?? (rows ?? [])[0];
    if (!row) { beep(220); setMsg({ kind: 'err', text: `لا يوجد صنف بالباركود: ${code}` }); return; }
    beep(880);
    onItem({
      ...row,
      baseUnitName: row.unitName,
      units: [{ unitId: Number(row.baseUnitId), unitName: row.unitName, factor: 1, sellPrice: Number(row.sellPrice), isDefault: true }],
    });
    setMsg({ kind: 'ok', text: `✓ ${row.name} — تمت الإضافة للسلة` });
  }

  function handleScan(code: string) {
    const now = Date.now();
    if (code === lastRef.current.code && now - lastRef.current.at < 1500) return;
    lastRef.current = { code, at: now };
    void lookup(code);
  }

  useEffect(() => {
    let cancelled = false;
    setMsg(null); setManual(''); setCameraError('');
    lastRef.current = { code: '', at: 0 };
    // Windows desktop Chrome has no native BarcodeDetector — use ZXing there.
    let zxingControls: any = null;
    if (!('BarcodeDetector' in window)) {
      (async () => {
        try {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          const hints = new Map<any, any>();
          hints.set(DecodeHintType.TRY_HARDER, true);
          const reader = new BrowserMultiFormatReader(hints);
          let misses = 0;
          zxingControls = await reader.decodeFromConstraints(
            {
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
                focusMode: 'continuous' as any,
              } as any,
              audio: false,
            } as any,
            videoRef.current as HTMLVideoElement,
            (result, err) => {
              const text = result?.getText?.();
              if (text) { misses = 0; handleScan(text); return; }
              if (err) {
                misses++;
                if (misses === 25) setMsg({ kind: 'err', text: 'لم يتم التعرف على الباركود — قرّب الكاميرا واجعل الباركود في المنتصف ومستقيمًا، أو اكتب الكود يدويًا' });
              }
            },
          );
        } catch (e: any) {
          setCameraError('تعذر تشغيل المسح بالكاميرا على هذا المتصفح — استخدم الإدخال اليدوي بالأسفل');
        }
      })();
      return () => {
        cancelled = true;
        try { zxingControls?.stop(); } catch {}
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      };
    }
    // Detection loop starts synchronously — never waits on camera permission.
    let detector: any;
    try { detector = new (window as any).BarcodeDetector({ formats: FORMATS }); }
    catch { detector = new (window as any).BarcodeDetector(); }
    timerRef.current = setInterval(async () => {
      if (cancelled) return;
      try {
        const codes = await detector.detect(videoRef.current);
        if (codes?.length && codes[0].rawValue) handleScan(String(codes[0].rawValue));
      } catch {}
    }, 300);
    // Camera acquisition runs on its own path; failures stay visible but do not
    // stop the scanner (the manual fallback remains available).
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        try {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            void videoRef.current.play().catch(() => {});
          }
        } catch {}
      } catch (e: any) {
        setCameraError(e?.message ?? 'تعذر تشغيل الكاميرا');
      }
    })();
    return () => {
      cancelled = true;
      if (timerRef.current) clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-5" data-testid="scanner-modal" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-lg font-extrabold">مسح الباركود بالكاميرا</h3>
          <button className="btn-soft" onClick={onClose}>إغلاق</button>
        </div>

        {!supported ? (
          <div className="rounded-xl bg-amber-50 text-amber-700 text-sm p-3 border border-amber-200" data-testid="scanner-unsupported">
            المتصفح لا يدعم المسح بالكاميرا. استخدم Chrome أو Edge على الجهاز، أو اكتب الباركود يدويًا في الحقل بالأسفل.
          </div>
        ) : cameraError ? (
          <div className="rounded-xl bg-rose-50 text-rose-700 text-sm p-3 border border-rose-200" data-testid="scanner-camera-error">
            {cameraError} — تحقق من صلاحية الكاميرا، أو استخدم الإدخال اليدوي بالأسفل.
          </div>
        ) : (
          <video ref={videoRef} playsInline muted className="w-full rounded-xl bg-black aspect-[4/3]" data-testid="scanner-video" />
        )}

        {msg && (
          <div className={'mt-3 rounded-xl p-3 text-sm ' + (msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')} data-testid="scanner-msg">
            {msg.text}
          </div>
        )}

        <label className="text-sm block mt-4">إدخال الباركود يدويًا
          <input
            className="input w-full mt-1" dir="ltr" data-testid="scanner-manual"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && manual.trim()) { handleScan(manual.trim()); setManual(''); } }}
            placeholder="اكتب الكود أو الباركود ثم Enter"
          />
        </label>

        <p className="text-[11px] text-slate-400 mt-3">قرّب الكاميرا واجعل الباركود في المنتصف ومستقيمًا — كل مسح ناجح يضيف الصنف للسلة تلقائياً مع صوت تأكيد، وتكرار نفس الصنف يزيد الكمية.</p>
      </div>
    </div>
  );
}
