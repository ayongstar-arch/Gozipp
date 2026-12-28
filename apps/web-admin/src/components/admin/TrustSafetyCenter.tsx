'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  ShieldAlert,
  AlertTriangle,
  KeyRound,
  MapPin,
  CheckCircle2,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  XCircle,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface SosEvent {
  id: string;
  user_id: string;
  user_type: string;
  trip_id?: string;
  notes?: string;
  status: 'ACTIVE' | 'RESOLVED' | 'FALSE_ALARM';
  lat?: number;
  lng?: number;
  created_at: string;
  resolved_by?: string;
  resolved_at?: string;
}

interface FraudAnomaly {
  id: string;
  type: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  description: string;
  targetId: string;
  targetType: string;
  timestamp: string;
}

export default function TrustSafetyCenter() {
  const [sosList, setSosList] = useState<SosEvent[]>([]);
  const [anomalies, setAnomalies] = useState<FraudAnomaly[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Admin-assisted PIN Recovery
  const [recoveryPhone, setRecoveryPhone] = useState('');
  const [recoveryRole, setRecoveryRole] = useState<'PASSENGER' | 'DRIVER'>('PASSENGER');
  const [issuingTicket, setIssuingTicket] = useState(false);
  const [issuedTicket, setIssuedTicket] = useState<{ ticket: string; expiresInMinutes?: number; phoneNumber?: string } | null>(null);
  const [copiedTicket, setCopiedTicket] = useState(false);

  const loadSafetyData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sosRes, fraudRes] = await Promise.all([
        adminFetch<SosEvent[]>('/api/v1/admin/sos'),
        adminFetch<FraudAnomaly[]>('/api/v1/admin/fraud/anomalies'),
      ]);
      setSosList(Array.isArray(sosRes) ? sosRes : []);
      setAnomalies(Array.isArray(fraudRes) ? fraudRes : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดข้อมูลศูนย์ความปลอดภัยไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSafetyData();
  }, [loadSafetyData]);

  const handleResolveSos = async (id: string, status: 'RESOLVED' | 'FALSE_ALARM') => {
    const notes = window.prompt(
      status === 'RESOLVED' ? 'ระบุบันทึกการช่วยเหลือ / ปิดเคส SOS:' : 'ระบุเหตุผลที่เป็นสัญญาณเตือนผิดพลาด:',
      status === 'RESOLVED' ? 'ติดต่อผู้แจ้งและประสานงานปลอดภัยแล้ว' : 'ผู้ใช้กดพลาด',
    );
    if (notes === null) return;
    try {
      await adminFetch(`/api/v1/admin/sos/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ status, notes }),
      });
      setToast(`อัปเดตสถานะ SOS เป็น ${status} แล้ว`);
      setTimeout(() => setToast(null), 4000);
      loadSafetyData();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleIssuePinRecovery = async () => {
    if (!recoveryPhone.trim()) return;
    setIssuingTicket(true);
    setError(null);
    setIssuedTicket(null);
    try {
      const res = await adminFetch<any>('/api/v1/admin/pin-recovery/issue', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber: recoveryPhone.trim(), role: recoveryRole }),
      });
      setIssuedTicket({
        ticket: res.ticket || res.recoveryTicket || res.code || JSON.stringify(res),
        expiresInMinutes: res.expiresInMinutes || 15,
        phoneNumber: recoveryPhone.trim(),
      });
      setToast('ออกตั๋วกู้คืน PIN แบบใช้ครั้งเดียวสำเร็จ (บันทึก Audit Log แล้ว)');
      setTimeout(() => setToast(null), 5000);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถออกตั๋วกู้คืน PIN ได้');
    } finally {
      setIssuingTicket(false);
    }
  };

  const activeSosCount = sosList.filter((s) => s.status === 'ACTIVE').length;

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className={`px-3.5 py-1.5 rounded-full text-xs font-black flex items-center gap-2 border ${
            activeSosCount > 0
              ? 'bg-red-500/20 text-red-300 border-red-500/40 animate-pulse'
              : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25'
          }`}>
            <ShieldAlert className="w-4 h-4" />
            <span>SOS ฉุกเฉินกำลังเปิดอยู่: {activeSosCount} เคส</span>
          </div>
          <span className="px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-300 text-xs font-bold">
            ตรวจพบความผิดปกติ (Fraud): {anomalies.length} รายการ
          </span>
        </div>

        <button
          onClick={loadSafetyData}
          className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white flex items-center gap-2"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>อัปเดตสด</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold">
          ⚠️ {error}
        </div>
      )}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          {toast}
        </div>
      )}

      {/* SOS Command Panel */}
      <div className="admin-glass rounded-3xl p-6 space-y-4">
        <h3 className="text-base font-black text-white flex items-center gap-2">
          <ShieldAlert className="w-5 h-5 text-red-400" />
          ศูนย์รับแจ้งเหตุฉุกเฉิน (SOS Alert Command)
        </h3>

        {sosList.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500 bg-slate-950/50 rounded-2xl border border-white/5">
            <CheckCircle2 className="w-9 h-9 text-emerald-500/40 mx-auto mb-2" />
            เหตุการณ์ปกติ ไม่มีสัญญาณขอความช่วยเหลือ SOS ในขณะนี้
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {sosList.map((evt) => (
              <div
                key={evt.id}
                className={`p-4 rounded-2xl border space-y-3 text-xs ${
                  evt.status === 'ACTIVE'
                    ? 'bg-red-500/10 border-red-500/40'
                    : 'bg-slate-950/70 border-white/5 opacity-80'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                      evt.status === 'ACTIVE'
                        ? 'bg-red-500 text-white'
                        : evt.status === 'RESOLVED'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-slate-700 text-slate-300'
                    }`}
                  >
                    {evt.status}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {new Date(evt.created_at).toLocaleString('th-TH')}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="font-bold text-white">
                    ผู้แจ้ง: {evt.user_type} ({evt.user_id.slice(0, 10)})
                    {evt.trip_id && <span className="text-slate-400 ml-2">• Trip #{evt.trip_id.slice(0, 8)}</span>}
                  </div>
                  {evt.notes && <div className="text-slate-300">รายละเอียด: {evt.notes}</div>}
                  {evt.lat && evt.lng && (
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${evt.lat}&mlon=${evt.lng}#map=17/${evt.lat}/${evt.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 font-bold pt-1"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>เปิดพิกัดเกิดเหตุ ({evt.lat.toFixed(5)}, {evt.lng.toFixed(5)})</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                {evt.status === 'ACTIVE' && (
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10">
                    <button
                      onClick={() => handleResolveSos(evt.id, 'FALSE_ALARM')}
                      className="py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 font-bold flex items-center justify-center gap-1"
                    >
                      <XCircle className="w-3.5 h-3.5" /> กดพลาด (False Alarm)
                    </button>
                    <button
                      onClick={() => handleResolveSos(evt.id, 'RESOLVED')}
                      className="py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black flex items-center justify-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> ช่วยเหลือเรียบร้อย
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Split: Fraud Detection + Admin PIN Recovery */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Fraud & Anomaly Engine */}
        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-400" />
            ตรวจจับพฤติกรรมผิดปกติ (Fraud & Anomaly Monitor)
          </h3>

          {anomalies.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500 bg-slate-950/50 rounded-2xl border border-white/5">
              ไม่พบพฤติกรรมเสี่ยง GPS Spoofing หรือการยกเลิกผิดปกติ
            </div>
          ) : (
            <div className="space-y-3 max-h-[340px] overflow-y-auto admin-scrollbar">
              {anomalies.map((a) => (
                <div key={a.id} className="p-4 rounded-2xl bg-slate-950/80 border border-white/10 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-white">{a.title}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        a.severity === 'HIGH'
                          ? 'bg-red-500/20 text-red-400'
                          : a.severity === 'MEDIUM'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {a.severity}
                    </span>
                  </div>
                  <p className="text-slate-400">{a.description}</p>
                  <div className="text-[10px] font-mono text-slate-500">
                    {a.targetType}: {a.targetId} • {new Date(a.timestamp).toLocaleString('th-TH')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Admin-Assisted PIN Recovery */}
        <div className="admin-glass rounded-3xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-emerald-400" />
              เครื่องมือกู้คืนรหัส PIN แบบปลอดภัย (Zero-Knowledge Recovery)
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              สำหรับผู้ใช้ที่ทำซิมการ์ดหาย หลังจากยืนยันตัวตนออฟไลน์แล้ว แอดมินสามารถออกตั๋วใช้ครั้งเดียว (แสดงเพียงครั้งเดียว) โดยแอดมินจะไม่เห็นรหัส PIN ใหม่ของผู้ใช้
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="sm:col-span-2">
              <label className="text-slate-400 font-bold block mb-1">เบอร์โทรศัพท์ผู้ใช้</label>
              <input
                type="text"
                placeholder="เช่น 0812345678"
                value={recoveryPhone}
                onChange={(e) => setRecoveryPhone(e.target.value)}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3.5 py-2.5 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">ประเภทบัญชี</label>
              <select
                value={recoveryRole}
                onChange={(e) => setRecoveryRole(e.target.value as any)}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2.5 text-white font-bold"
              >
                <option value="PASSENGER">ผู้โดยสาร</option>
                <option value="DRIVER">คนขับ</option>
              </select>
            </div>
          </div>

          <button
            disabled={issuingTicket || !recoveryPhone.trim()}
            onClick={handleIssuePinRecovery}
            className="w-full py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-xs shadow-lg shadow-emerald-500/20"
          >
            {issuingTicket ? 'กำลังสร้างตั๋วกู้คืน...' : 'ออกตั๋วกู้คืน PIN (Single-Use Ticket)'}
          </button>

          {issuedTicket && (
            <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
              <div className="text-[11px] font-bold text-emerald-300">
                ตั๋วกู้คืนสำหรับ {issuedTicket.phoneNumber} (แสดงเพียงครั้งเดียว • หมดอายุใน {issuedTicket.expiresInMinutes} นาที):
              </div>
              <div className="flex items-center justify-between gap-2 bg-slate-950 p-3 rounded-xl border border-white/10">
                <code className="text-sm font-black text-white tracking-wider break-all">{issuedTicket.ticket}</code>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(issuedTicket.ticket);
                    setCopiedTicket(true);
                    setTimeout(() => setCopiedTicket(false), 2000);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-black text-xs flex items-center gap-1 shrink-0"
                >
                  {copiedTicket ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedTicket ? 'คัดลอกแล้ว' : 'คัดลอก'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
