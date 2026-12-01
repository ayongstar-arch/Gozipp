'use client';
import React, { useEffect, useState } from 'react';
import { adminFetch } from '@/lib/adminApi';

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

/** OTP funnel (requested -> sent -> verified) for the last 7 days, from GET /api/v1/admin/otp-metrics. */
export default function OtpFunnelPanel() {
  const [days, setDays] = useState<OtpDay[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminFetch<{ days: OtpDay[] }>('/api/v1/admin/otp-metrics?days=7')
      .then((res) => setDays(res.days || []))
      .catch((e) => setError(e.message || 'โหลดข้อมูล OTP ไม่สำเร็จ'));
  }, []);

  const today = days[days.length - 1];
  const lowDelivery = today && today.requested >= 20 && today.deliveryRatePct < 80;

  return (
    <div className="mt-6 rounded-2xl border border-slate-700/60 bg-slate-900/40 p-5">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-base font-bold text-white">OTP สมัครสมาชิก (7 วัน)</h3>
        {lowDelivery && (
          <span className="rounded-full bg-red-500/15 px-3 py-1 text-xs font-semibold text-red-300">อัตราส่ง SMS วันนี้ต่ำกว่า 80%</span>
        )}
      </div>
      {error ? (
        <p className="text-sm text-red-300">{error}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-slate-200">
            <thead className="text-xs text-slate-400">
              <tr>
                <th className="py-2 text-left">วันที่</th>
                <th className="py-2 text-right">ขอ</th>
                <th className="py-2 text-right">ส่งสำเร็จ</th>
                <th className="py-2 text-right">ส่งล้มเหลว</th>
                <th className="py-2 text-right">ยืนยันสำเร็จ</th>
                <th className="py-2 text-right">กรอกผิด</th>
                <th className="py-2 text-right">อัตราส่งถึง %</th>
                <th className="py-2 text-right">ยืนยัน/ส่ง %</th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((d) => (
                <tr key={d.date} className="border-t border-slate-800">
                  <td className="py-2">{d.date}</td>
                  <td className="py-2 text-right">{d.requested}</td>
                  <td className="py-2 text-right">{d.sent}</td>
                  <td className="py-2 text-right">{d.sendFailed}</td>
                  <td className="py-2 text-right">{d.verified}</td>
                  <td className="py-2 text-right">{d.verifyFailed}</td>
                  <td className="py-2 text-right">{d.deliveryRatePct}</td>
                  <td className="py-2 text-right">{d.conversionPct}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
