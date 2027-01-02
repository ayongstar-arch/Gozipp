'use client';

import React, { useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, Info, Pencil, Plus, Star } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { usePassCatalog, type PassOverview, type PassPackageRow } from '@/lib/passMode';
import { useAdminStore } from '@/stores/adminStore';
import PassPackageForm from './PassPackageForm';
import TrialDaysForm from './TrialDaysForm';

const EDITORS = ['ADMIN', 'FINANCE', 'SUPER_ADMIN'];

const baht = (n: number) => `฿${n.toLocaleString('th-TH')}`;

interface Props {
  refreshKey?: number;
  /** When true, hides the standalone KPI row (used inside FinancePromotionsPanel where KPIs are unified at the top). */
  embedded?: boolean;
  onChanged?: () => void;
}

/** Passenger GOZIPP Pass package catalog, rules, and 30-day sales breakdown. */
export default function PassOverviewPanel({ refreshKey = 0, embedded = false, onChanged }: Props) {
  const catalog = usePassCatalog();
  const [data, setData] = useState<PassOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PassPackageRow | 'new' | null>(null);
  const [editingTrial, setEditingTrial] = useState(false);
  const [saved, setSaved] = useState<{ message: string; count: number }>({ message: '', count: 0 });
  const role = useAdminStore((s) => s.currentRole || s.adminUser?.role);
  const canEdit = Boolean(data) && EDITORS.includes(role ?? '');

  useEffect(() => {
    let active = true;
    adminFetch<PassOverview>('/api/v1/admin/pass/overview')
      .then((res) => {
        if (!active) return;
        setData(res.enabled ? res : null);
        setError(null);
      })
      .catch((e: any) => active && setError(e?.message || 'โหลดตัวเลขไม่สำเร็จ'));
    return () => {
      active = false;
    };
  }, [refreshKey, saved.count]);

  const packages: Array<PassPackageRow | NonNullable<typeof catalog.packages>[number]> =
    data?.packages ?? catalog.packages ?? [];

  const rules = data?.rules ?? {
    trialDays: catalog.trialDays ?? 14,
    freeRidesPerMonth: 2,
    maxScheduledRides: 3,
    pointsPerDay: 3,
    referralDays: 3,
  };

  const kpiCards = data
    ? [
        ['ยอดขายวันนี้', baht(data.salesBaht.today), `30 วันล่าสุด ${baht(data.salesBaht.last30Days)}`],
        ['ผู้โดยสารที่มี Pass', data.members.withPass.toLocaleString(), 'ซื้อ แลก หรือได้รับวันเพิ่ม'],
        ['อยู่ในช่วงทดลอง', data.members.onTrial.toLocaleString(), `ผู้สมัครใหม่ได้ ${rules.trialDays} วัน`],
        ['หมดอายุแล้ว', data.members.expired.toLocaleString(), `เหลือเที่ยวฟรี ${rules.freeRidesPerMonth} เที่ยว/เดือน`],
      ]
    : [];

  return (
    <section className={embedded ? 'space-y-5' : 'admin-glass rounded-2xl p-4 sm:p-6 space-y-5'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <CalendarDays className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>แพ็กเกจ GOZIPP Pass ที่ขายให้ผู้โดยสาร</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            ผู้โดยสารจ่ายเป็นวันใช้งานผ่าน PromptPay ไม่มีค่าบริการต่อเที่ยว และคนขับรับค่าโดยสารเต็ม 100% (GP 0%)
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setEditing('new')}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>เพิ่มแพ็กเกจ</span>
          </button>
        )}
      </div>

      {saved.message && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{saved.message}</span>
        </div>
      )}

      {editing && (
        <PassPackageForm
          key={editing === 'new' ? 'new' : editing.id}
          pkg={editing === 'new' ? null : editing}
          nextSortOrder={Math.max(0, ...(data?.packages ?? []).map((p) => p.sortOrder)) + 10}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setSaved((s) => ({ message, count: s.count + 1 }));
            onChanged?.();
          }}
        />
      )}

      {error && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
          แสดงเฉพาะรายการแพ็กเกจสาธารณะ: {error}
        </div>
      )}

      {!embedded && kpiCards.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {kpiCards.map(([label, value, hint]) => (
            <div key={label} className="p-4 rounded-2xl bg-slate-950/70 border border-white/10">
              <div className="text-[11px] font-semibold text-slate-400">{label}</div>
              <div className="text-2xl font-bold text-white tabular-nums mt-1">{value}</div>
              <div className="text-[11px] text-slate-500 mt-1">{hint}</div>
            </div>
          ))}
        </div>
      )}

      {/* Package Cards Grid (mirrors passenger app packages) */}
      {packages.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {packages.map((p) => {
            const isRecommended = 'recommended' in p && p.recommended;
            const isActive = 'active' in p ? p.active : true;
            const tagline = 'tagline' in p ? p.tagline : '';
            const sold30 = 'sold30Days' in p ? p.sold30Days : null;
            const baht30 = 'baht30Days' in p ? p.baht30Days : null;
            return (
              <div
                key={p.id}
                className={`rounded-2xl border p-4 flex flex-col gap-3 transition-colors ${
                  !isActive
                    ? 'border-white/5 bg-slate-950/40 opacity-65'
                    : isRecommended
                    ? 'border-emerald-500/45 bg-emerald-500/[0.06]'
                    : 'border-white/10 bg-slate-950/70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-base font-bold text-white">{p.name}</span>
                      {isRecommended && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                          <Star className="w-2.5 h-2.5 fill-current" /> แนะนำ
                        </span>
                      )}
                      {!isActive && (
                        <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                          ปิดขาย
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">ID: {p.id}</div>
                  </div>
                  {canEdit && 'sold30Days' in p && (
                    <button
                      type="button"
                      onClick={() => setEditing(p)}
                      aria-label={`แก้ไขแพ็กเกจ ${p.name}`}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white/5 hover:bg-emerald-500/20 border border-white/10 hover:border-emerald-500/30 text-slate-200 hover:text-emerald-300 font-semibold text-[11px] inline-flex items-center gap-1 shrink-0 transition-colors"
                    >
                      <Pencil className="w-3 h-3" /> แก้ไข
                    </button>
                  )}
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <div>
                    <span className="text-2xl font-bold text-white tabular-nums">{baht(p.amountBaht)}</span>
                    <span className="text-xs text-slate-400 ml-1.5">/ {p.days} วัน</span>
                  </div>
                  <span className="text-xs font-semibold text-emerald-400 tabular-nums">
                    ฿{(p.amountBaht / p.days).toFixed(2)}/วัน
                  </span>
                </div>

                {tagline && <p className="text-xs text-slate-400 leading-snug">{tagline}</p>}

                {sold30 !== null && baht30 !== null && (
                  <div className="mt-auto pt-2.5 border-t border-white/10 flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-slate-400">ขายได้ (30 วัน): <strong className="text-white">{sold30}</strong> ครั้ง</span>
                    <span className="font-semibold text-emerald-400">{baht(baht30)}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Rules Summary Strip */}
      <div className="rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300">
        <span className="inline-flex items-center gap-1.5 font-semibold text-white">
          <Info className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          กติกาสิทธิ์ผู้โดยสาร:
        </span>
        <span className="inline-flex items-center gap-2 tabular-nums">
          {rules.trialDays > 0
            ? <span>ทดลองใช้ฟรี <strong className="text-emerald-300">{rules.trialDays} วัน</strong> หลังสมัคร</span>
            : <span>ไม่มีช่วงทดลองฟรี</span>}
          {canEdit && !editingTrial && (
            <button
              type="button"
              aria-label="แก้ไขจำนวนวันทดลองฟรี"
              onClick={() => setEditingTrial(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/15 px-3 font-semibold text-white hover:bg-white/5"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden /> แก้ไข
            </button>
          )}
        </span>
        <span className="tabular-nums">ไม่มี Pass เรียกฟรี <strong className="text-sky-300">{rules.freeRidesPerMonth} เที่ยว/เดือน</strong></span>
        <span className="tabular-nums">นัดหมายล่วงหน้าสูงสุด <strong className="text-white">{rules.maxScheduledRides} เที่ยว</strong></span>
        <span className="tabular-nums">อัตราแลกแต้มปกติ <strong className="text-amber-300">{rules.pointsPerDay} แต้ม = 1 วัน</strong></span>
      </div>

      {editingTrial && (
        <TrialDaysForm
          current={rules.trialDays}
          onClose={() => setEditingTrial(false)}
          onSaved={(message) => {
            setEditingTrial(false);
            setSaved((s) => ({ message, count: s.count + 1 }));
            onChanged?.();
          }}
        />
      )}

      {/* Compact Data Table for audit scanning */}
      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-950/60">
        <table className="w-full min-w-[560px] text-left text-xs whitespace-nowrap tabular-nums">
          <thead className="bg-slate-900 text-slate-400 border-b border-white/10">
            <tr>
              <th className="py-3 px-4">แพ็กเกจ</th>
              <th className="py-3 px-4">สถานะ</th>
              <th className="py-3 px-4 text-right">ราคา</th>
              <th className="py-3 px-4 text-right">วันใช้งาน</th>
              <th className="py-3 px-4 text-right">เฉลี่ยต่อวัน</th>
              {data && <th className="py-3 px-4 text-right">ขายได้ (30 วัน)</th>}
              {data && <th className="py-3 px-4 text-right">ยอดเงิน (30 วัน)</th>}
              {canEdit && <th className="py-3 px-4 text-right">จัดการ</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5 text-slate-300">
            {packages.length === 0 ? (
              <tr>
                <td colSpan={canEdit ? 8 : 7} className="py-8 text-center text-slate-500">
                  ยังไม่มีแพ็กเกจ GOZIPP Pass ในฐานข้อมูล
                </td>
              </tr>
            ) : (
              packages.map((p) => {
                const isActive = 'active' in p ? p.active : true;
                return (
                  <tr key={p.id} className={!isActive ? 'opacity-60' : 'hover:bg-white/[0.02]'}>
                    <td className="py-3 px-4 font-semibold text-white">
                      {p.name}
                      {'recommended' in p && p.recommended && (
                        <span className="ml-2 text-[10px] text-emerald-300 font-bold">แนะนำ</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          isActive ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {isActive ? 'เปิดขาย' : 'ปิดขาย'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono">{baht(p.amountBaht)}</td>
                    <td className="py-3 px-4 text-right font-mono">{p.days} วัน</td>
                    <td className="py-3 px-4 text-right font-mono text-emerald-400">
                      ฿{(p.amountBaht / p.days).toFixed(2)}
                    </td>
                    {'sold30Days' in p && <td className="py-3 px-4 text-right font-mono">{p.sold30Days}</td>}
                    {'sold30Days' in p && (
                      <td className="py-3 px-4 text-right font-mono font-semibold text-emerald-400">
                        {baht(p.baht30Days)}
                      </td>
                    )}
                    {canEdit && 'sold30Days' in p && (
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setEditing(p)}
                          className="min-h-[32px] px-3 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-semibold text-[11px] inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3 h-3" /> แก้ไข
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {data && (
        <p className="text-[11px] text-slate-400 tabular-nums">
          วันใช้งานที่ให้ไปใน 30 วันล่าสุด: ซื้อ <strong className="text-white">{data.days30Days.purchased.toLocaleString()}</strong> •
          แลกแต้มเดิม <strong className="text-white">{data.days30Days.converted.toLocaleString()}</strong> •
          ชวนเพื่อน/แชร์ <strong className="text-white">{data.days30Days.rewards.toLocaleString()}</strong> •
          ทีมงานปรับสุทธิ <strong className="text-white">{data.days30Days.staff.toLocaleString()}</strong> วัน
        </p>
      )}
    </section>
  );
}
