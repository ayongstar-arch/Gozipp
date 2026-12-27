'use client';

import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { invalidatePassCatalog, type PassPackageRow } from '@/lib/passMode';

interface Props {
  /** null creates a new package. */
  pkg: PassPackageRow | null;
  nextSortOrder: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}

const inputCls =
  'h-10 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-50';
const labelCls = 'block text-xs font-semibold text-slate-300 mb-1.5';

export default function PassPackageForm({ pkg, nextSortOrder, onClose, onSaved }: Props) {
  const [form, setForm] = useState({
    name: pkg?.name ?? '',
    amountBaht: String(pkg?.amountBaht ?? ''),
    days: String(pkg?.days ?? ''),
    tagline: pkg?.tagline ?? '',
    sortOrder: String(pkg?.sortOrder ?? nextSortOrder),
    recommended: pkg?.recommended ?? false,
    active: pkg?.active ?? true,
  });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = Number(form.amountBaht);
  const days = Number(form.days);
  const perDay = amount > 0 && days > 0 ? (amount / days).toFixed(2) : '-';

  const validateAndConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError('กรุณาระบุชื่อแพ็กเกจ');
      return;
    }
    if (!Number.isInteger(amount) || amount < 20 || amount > 10000) {
      setError('ราคาต้องเป็นจำนวนเต็ม 20 – 10,000 บาท (PromptPay ขั้นต่ำ 20 บาท)');
      return;
    }
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setError('จำนวนวันต้องเป็นจำนวนเต็ม 1 – 365 วัน');
      return;
    }
    setConfirming(true);
  };

  const commitSave = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/v1/admin/pass/packages${pkg ? `/${encodeURIComponent(pkg.id)}` : ''}`, {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.trim(),
          amountBaht: amount,
          days,
          tagline: form.tagline.trim(),
          sortOrder: Number(form.sortOrder) || 0,
          recommended: form.recommended && form.active,
          active: form.active,
        }),
      });
      invalidatePassCatalog();
      onSaved(`บันทึกแพ็กเกจ "${form.name.trim()}" (${amount} บาท / ${days} วัน) แล้ว`);
    } catch (err: any) {
      const message = err?.message;
      setError(Array.isArray(message) ? message.join(', ') : message || 'บันทึกไม่สำเร็จ');
      setConfirming(false);
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={validateAndConfirm}
      className="rounded-2xl border border-emerald-500/30 bg-slate-900 p-4 sm:p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-bold text-white">
          {pkg ? `แก้ไขแพ็กเกจ ${pkg.name}` : 'เพิ่มแพ็กเกจ GOZIPP Pass ใหม่'}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5"
          aria-label="ปิดฟอร์ม"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div>
          <label htmlFor="pass-pkg-name" className={labelCls}>
            ชื่อแพ็กเกจ
          </label>
          <input
            id="pass-pkg-name"
            required
            maxLength={20}
            value={form.name}
            placeholder="เช่น Mini, S, M, L"
            onChange={(e) => {
              setForm({ ...form, name: e.target.value });
              setConfirming(false);
            }}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="pass-pkg-price" className={labelCls}>
            ราคา (บาท)
          </label>
          <input
            id="pass-pkg-price"
            required
            type="number"
            min={20}
            max={10000}
            step={1}
            value={form.amountBaht}
            placeholder="99"
            onChange={(e) => {
              setForm({ ...form, amountBaht: e.target.value });
              setConfirming(false);
            }}
            className={`${inputCls} tabular-nums font-semibold`}
          />
        </div>
        <div>
          <label htmlFor="pass-pkg-days" className={labelCls}>
            จำนวนวันใช้งาน
          </label>
          <input
            id="pass-pkg-days"
            required
            type="number"
            min={1}
            max={365}
            step={1}
            value={form.days}
            placeholder="30"
            onChange={(e) => {
              setForm({ ...form, days: e.target.value });
              setConfirming(false);
            }}
            className={`${inputCls} tabular-nums font-semibold`}
          />
        </div>
        <div>
          <label htmlFor="pass-pkg-sort" className={labelCls}>
            ลำดับแสดงผล (น้อยขึ้นก่อน)
          </label>
          <input
            id="pass-pkg-sort"
            required
            type="number"
            min={0}
            max={9999}
            step={1}
            value={form.sortOrder}
            onChange={(e) => {
              setForm({ ...form, sortOrder: e.target.value });
              setConfirming(false);
            }}
            className={`${inputCls} tabular-nums`}
          />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="pass-pkg-tagline" className={labelCls}>
            คำอธิบายสั้น (แสดงบนแอปผู้โดยสาร)
          </label>
          <input
            id="pass-pkg-tagline"
            maxLength={60}
            value={form.tagline}
            placeholder="เช่น คุ้มค่าสำหรับใช้งานประจำ"
            onChange={(e) => {
              setForm({ ...form, tagline: e.target.value });
              setConfirming(false);
            }}
            className={inputCls}
          />
        </div>

        <div className="sm:col-span-2 flex flex-wrap items-center gap-x-5 gap-y-2.5 pt-1 sm:pt-6 text-xs font-semibold text-slate-200">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(e) => {
                setForm({ ...form, active: e.target.checked });
                setConfirming(false);
              }}
              className="h-4 w-4 accent-emerald-500"
            />
            <span>เปิดขายบนแอปผู้โดยสาร</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              disabled={!form.active}
              checked={form.active && form.recommended}
              onChange={(e) => {
                setForm({ ...form, recommended: e.target.checked });
                setConfirming(false);
              }}
              className="h-4 w-4 accent-emerald-500"
            />
            <span>ติดป้าย “แนะนำ”</span>
          </label>
          <span className="text-emerald-300 font-semibold tabular-nums">เฉลี่ยวันละ ฿{perDay}</span>
        </div>
      </div>

      <p className="text-xs text-slate-400">
        ผู้โดยสารที่ซื้อไปแล้วหรือมี QR ค้างชำระอยู่ จะได้รับราคาและจำนวนวันตามตอนเริ่มรายการ
      </p>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {confirming ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-amber-200 leading-relaxed">
            <strong>ยืนยันการเปลี่ยนแปลง:</strong>{' '}
            {pkg
              ? `แก้ "${pkg.name}" จาก ฿${pkg.amountBaht}/${pkg.days} วัน เป็น ฿${amount}/${days} วัน`
              : `เพิ่ม "${form.name.trim()}" ราคา ฿${amount} / ${days} วัน`}
            {!form.active ? ' (สถานะ: ปิดขาย)' : ' (มีผลกับการซื้อใหม่ทันที)'}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void commitSave()}
              className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{busy ? 'กำลังบันทึก...' : 'ยืนยันบันทึก'}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-xs"
            >
              แก้ไขต่อ
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className="min-h-[40px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors"
          >
            บันทึกแพ็กเกจ
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold text-xs transition-colors"
          >
            ยกเลิก
          </button>
        </div>
      )}
    </form>
  );
}
