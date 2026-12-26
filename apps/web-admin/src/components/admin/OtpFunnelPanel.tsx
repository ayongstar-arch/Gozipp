'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { adminFetch } from '@/lib/adminApi';
import { useAdminStore } from '@/stores/adminStore';

interface OtpDay {
  date: string;
  requested: number;
  sent: number;
  sendFailed: number;
  verified: number;
  verifyFailed: number;
  deliveryRatePct: number;
  conversionPct: number;
}

type OtpProviderName = 'firebase' | 'thaibulksms';

interface OtpProviderStatus {
  activeProvider: OtpProviderName;
  source: 'redis_override' | 'env_default';
  envDefault: OtpProviderName;
  firebaseConfigured: boolean;
  thaibulksmsConfigured: boolean;
  thaibulksmsSenderName: string;
  dailySmsBudget: number;
  dailySmsUsed: number;
  turnstileEnabled: boolean;
  turnstileSiteKeyConfigured: boolean;
  thaibulksmsCredit?: { standard: number; corporate: number } | { error: string };
}

/** OTP funnel (requested -> sent -> verified) for the last 7 days + SUPER_ADMIN provider toggle. */
export default function OtpFunnelPanel() {
  const currentRole = useAdminStore((s) => s.currentRole);
  const isSuperAdmin = currentRole === 'SUPER_ADMIN';

  const [days, setDays] = useState<OtpDay[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [providerStatus, setProviderStatus] = useState<OtpProviderStatus | null>(null);
  const [providerLoading, setProviderLoading] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<OtpProviderName | null>(null);
  const [providerMessage, setProviderMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    adminFetch<{ days: OtpDay[] }>('/api/v1/admin/otp-metrics?days=7')
      .then((res) => setDays(res.days || []))
      .catch((e) => setError(e.message || 'โหลดข้อมูล OTP ไม่สำเร็จ'));
  }, []);

  const loadProviderStatus = useCallback(async (checkCredit = true) => {
    if (!isSuperAdmin) return;
    setProviderLoading(true);
    try {
      const data = await adminFetch<OtpProviderStatus>(
        `/api/v1/admin/otp-provider${checkCredit ? '?checkCredit=true' : ''}`,
      );
      setProviderStatus(data);
    } catch (e: any) {
      setProviderMessage({ type: 'err', text: e?.message || 'โหลดสถานะผู้ให้บริการ OTP ไม่สำเร็จ' });
    } finally {
      setProviderLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    if (isSuperAdmin) {
      loadProviderStatus(true);
    }
  }, [isSuperAdmin, loadProviderStatus]);

  const handleSwitchProvider = async (target: OtpProviderName) => {
    if (!providerStatus || switchingTo || providerStatus.activeProvider === target) return;

    const label = target === 'thaibulksms' ? 'ThaiBulkSMS (SMS API v2)' : 'Firebase Phone Auth (ฟรี 10/วัน)';
    const credit = providerStatus.thaibulksmsCredit;
    const isZeroCredit =
      target === 'thaibulksms' &&
      credit &&
      !('error' in credit) &&
      (credit.standard + credit.corporate <= 0);
    const confirmText = isZeroCredit
      ? `เครดิต ThaiBulkSMS คงเหลือเป็น 0 (Standard: 0, Corporate: 0)\nยืนยันการสลับไปใช้ ${label} หรือไม่?`
      : `ยืนยันการสลับผู้ให้บริการ OTP เป็น ${label} หรือไม่?\nการเปลี่ยนแปลงจะมีผลทันทีทั้งแอปผู้โดยสารและคนขับ`;

    if (typeof window !== 'undefined' && !window.confirm(confirmText)) return;

    setSwitchingTo(target);
    setProviderMessage(null);
    try {
      await adminFetch('/api/v1/admin/otp-provider', {
        method: 'POST',
        body: JSON.stringify({ provider: target }),
      });
      setProviderMessage({
        type: 'ok',
        text: `สลับผู้ให้บริการ OTP เป็น ${label} สำเร็จ (มีผลทันทีทั้งแอปผู้โดยสารและคนขับ)`,
      });
      await loadProviderStatus(true);
    } catch (e: any) {
      setProviderMessage({ type: 'err', text: e?.message || 'สลับผู้ให้บริการ OTP ไม่สำเร็จ' });
    } finally {
      setSwitchingTo(null);
    }
  };

  const today = days[days.length - 1];
  const lowDelivery = today && today.requested >= 20 && today.deliveryRatePct < 80;
  const credit = providerStatus?.thaibulksmsCredit;
  const hasZeroCredit =
    credit && !('error' in credit) && credit.standard + credit.corporate <= 0;

  return (
    <div className="mt-6 space-y-4">
      {isSuperAdmin && (
        <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/60 p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">จัดการผู้ให้บริการ OTP (Super Admin)</h3>
              <p className="text-xs text-slate-400">
                สลับระหว่าง Firebase Phone Auth และ ThaiBulkSMS ได้ทันทีโดยไม่ต้องรีสตาร์ตเซิร์ฟเวอร์
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadProviderStatus(true)}
              disabled={providerLoading || switchingTo !== null}
              className="min-h-[38px] rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {providerLoading ? 'กำลังตรวจสอบ...' : 'รีเฟรชสถานะ / เช็คเครดิต'}
            </button>
          </div>

          {providerMessage && (
            <div
              className={`mb-3 rounded-xl border px-3 py-2 text-xs font-medium ${
                providerMessage.type === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/40 bg-red-500/10 text-red-300'
              }`}
            >
              {providerMessage.text}
            </div>
          )}

          {providerStatus && (
            <>
              <div className="mb-4 flex flex-wrap gap-2 text-xs tabular-nums">
                <span className="rounded-full bg-emerald-500/15 px-3 py-1 font-semibold text-emerald-300">
                  กำลังใช้งาน: {providerStatus.activeProvider === 'thaibulksms' ? 'ThaiBulkSMS' : 'Firebase Phone Auth'}
                </span>
                <span className="rounded-full bg-slate-800 px-3 py-1 text-slate-300">
                  แหล่งค่า: {providerStatus.source === 'redis_override' ? 'สลับผ่าน Admin' : 'ค่าเริ่มต้น .env'}
                </span>
                <span className="rounded-full bg-slate-800 px-3 py-1 text-slate-300">
                  งบ SMS วันนี้: {providerStatus.dailySmsUsed} / {providerStatus.dailySmsBudget}
                </span>
                <span
                  className={`rounded-full px-3 py-1 font-semibold ${
                    providerStatus.turnstileEnabled
                      ? 'bg-sky-500/15 text-sky-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  Turnstile: {providerStatus.turnstileEnabled ? 'เปิดใช้งาน' : 'ปิดอยู่'}
                </span>
                {credit && !('error' in credit) && (
                  <span
                    className={`rounded-full px-3 py-1 font-semibold ${
                      hasZeroCredit
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    เครดิต ThaiBulkSMS: Standard {credit.standard} | Corporate {credit.corporate}
                  </span>
                )}
                {credit && 'error' in credit && (
                  <span className="rounded-full bg-red-500/15 px-3 py-1 text-red-300">
                    เครดิต ThaiBulkSMS: {credit.error}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => handleSwitchProvider('firebase')}
                  disabled={
                    switchingTo !== null ||
                    providerStatus.activeProvider === 'firebase' ||
                    !providerStatus.firebaseConfigured
                  }
                  className={`min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-bold text-left sm:text-center transition ${
                    providerStatus.activeProvider === 'firebase'
                      ? 'border border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border border-slate-600 bg-slate-800 text-white hover:border-emerald-400 hover:bg-slate-700'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {switchingTo === 'firebase'
                    ? 'กำลังสลับ...'
                    : providerStatus.activeProvider === 'firebase'
                      ? '✓ ใช้ Firebase Phone Auth อยู่'
                      : 'สลับเป็น Firebase Phone Auth (ฟรี 10/วัน)'}
                </button>

                <button
                  type="button"
                  onClick={() => handleSwitchProvider('thaibulksms')}
                  disabled={
                    switchingTo !== null ||
                    providerStatus.activeProvider === 'thaibulksms' ||
                    !providerStatus.thaibulksmsConfigured
                  }
                  className={`min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-bold text-left sm:text-center transition ${
                    providerStatus.activeProvider === 'thaibulksms'
                      ? 'border border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border border-slate-600 bg-slate-800 text-white hover:border-emerald-400 hover:bg-slate-700'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {switchingTo === 'thaibulksms'
                    ? 'กำลังสลับ...'
                    : providerStatus.activeProvider === 'thaibulksms'
                      ? `✓ ใช้ ThaiBulkSMS อยู่ (Sender: ${providerStatus.thaibulksmsSenderName})`
                      : `สลับเป็น ThaiBulkSMS (Sender: ${providerStatus.thaibulksmsSenderName})`}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="rounded-2xl border border-slate-700/60 bg-slate-900/40 p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-white">OTP สมัครสมาชิก (7 วัน)</h3>
          {lowDelivery && (
            <span className="rounded-full bg-red-500/15 px-3 py-1 text-xs font-semibold text-red-300">
              อัตราส่ง SMS วันนี้ต่ำกว่า 80%
            </span>
          )}
        </div>
        {error ? (
          <p className="text-sm text-red-300">{error}</p>
        ) : (
          <div className="overflow-x-auto -mx-2 px-2">
            <table className="w-full min-w-[560px] text-sm text-slate-200 whitespace-nowrap tabular-nums">
              <thead className="text-xs text-slate-400">
                <tr>
                  <th className="py-2 pr-3 text-left">วันที่</th>
                  <th className="py-2 px-2 text-right">ขอ</th>
                  <th className="py-2 px-2 text-right">ส่งสำเร็จ</th>
                  <th className="py-2 px-2 text-right">ส่งล้มเหลว</th>
                  <th className="py-2 px-2 text-right">ยืนยันสำเร็จ</th>
                  <th className="py-2 px-2 text-right">กรอกผิด</th>
                  <th className="py-2 px-2 text-right">อัตราส่งถึง %</th>
                  <th className="py-2 pl-2 text-right">ยืนยัน/ส่ง %</th>
                </tr>
              </thead>
              <tbody>
                {[...days].reverse().map((d) => (
                  <tr key={d.date} className="border-t border-slate-800">
                    <td className="py-2 pr-3">{d.date}</td>
                    <td className="py-2 px-2 text-right">{d.requested}</td>
                    <td className="py-2 px-2 text-right">{d.sent}</td>
                    <td className="py-2 px-2 text-right">{d.sendFailed}</td>
                    <td className="py-2 px-2 text-right">{d.verified}</td>
                    <td className="py-2 px-2 text-right">{d.verifyFailed}</td>
                    <td className="py-2 px-2 text-right">{d.deliveryRatePct}</td>
                    <td className="py-2 pl-2 text-right">{d.conversionPct}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
