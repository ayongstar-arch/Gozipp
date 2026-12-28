'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  LifeBuoy,
  Search,
  MessageSquare,
  ShieldCheck,
  Clock,
  CheckCircle2,
  RotateCcw,
  RefreshCw,
  AlertTriangle,
  X,
} from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';
import { usePassCatalog } from '@/lib/passMode';

interface TicketItem {
  id: string;
  ticketNo: string;
  reporterId: string;
  reporterRole: string;
  tripId?: string;
  category: string;
  priority: string;
  subject: string;
  description: string;
  status: string;
  assignedTo?: string;
  resolutionNote?: string;
  refundedPoints: number;
  createdAt: string;
}

export default function SupportDisputeCenter() {
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Trip Timeline & Chat Replay Inspector
  const [inspectTripId, setInspectTripId] = useState('');
  const [tripReplay, setTripReplay] = useState<any | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // DLT Auto-Compliance Sweep Summary
  const [compliance, setCompliance] = useState<any | null>(null);
  const passOn = usePassCatalog().enabled;
  const [resolveModal, setResolveModal] = useState<{
    ticket: TicketItem;
    status: 'INVESTIGATING' | 'RESOLVED' | 'REJECTED';
    note: string;
    compensation: number;
    busy: boolean;
  } | null>(null);

  // Create Ticket Form (Walk-in / Call-center CS)
  const [newTicket, setNewTicket] = useState({
    reporterId: '',
    reporterRole: 'PASSENGER',
    tripId: '',
    category: 'GENERAL',
    priority: 'MEDIUM',
    subject: '',
    description: '',
  });

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch<{ tickets: TicketItem[] }>(`/api/v1/admin/support/tickets?status=${statusFilter}`);
      setTickets(Array.isArray(res?.tickets) ? res.tickets : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดรายการตั๋วซัพพอร์ตไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  const handleInspectTrip = async (idToInspect?: string) => {
    const tid = (idToInspect ?? inspectTripId).trim();
    if (!tid) return;
    setInspectLoading(true);
    setError(null);
    try {
      const data = await adminFetch<any>(`/api/v1/admin/trips/${encodeURIComponent(tid)}/inspect`);
      setTripReplay(data);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setInspectLoading(false);
    }
  };

  const handleConfirmResolveTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveModal) return;
    setResolveModal((prev) => (prev ? { ...prev, busy: true } : null));
    setError(null);
    const { ticket, status, note, compensation } = resolveModal;
    const refundPoints = !passOn && status === 'RESOLVED' && ticket.reporterRole === 'PASSENGER' ? compensation : 0;
    const compensationDays = passOn && status === 'RESOLVED' && ticket.reporterRole === 'PASSENGER' ? compensation : 0;
    try {
      const res = await adminFetch<{ message?: string }>(`/api/v1/admin/support/tickets/${encodeURIComponent(ticket.ticketNo)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          status,
          resolutionNote: note.trim() || 'ตรวจสอบหลักฐานทริปและติดต่อผู้ใช้เรียบร้อยแล้ว',
          refundPoints,
          compensationDays,
        }),
      });
      notify(res?.message || `อัปเดตเคส ${ticket.ticketNo} สำเร็จ`);
      setResolveModal(null);
      loadTickets();
    } catch (err: any) {
      setError(err?.message || 'อัปเดตเคสไม่สำเร็จ');
      setResolveModal((prev) => (prev ? { ...prev, busy: false } : null));
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicket.subject.trim()) return;
    try {
      await adminFetch('/api/v1/admin/support/tickets', {
        method: 'POST',
        body: JSON.stringify(newTicket),
      });
      notify('เปิดตั๋วรับแจ้งปัญหาใหม่สำเร็จ');
      setNewTicket({
        reporterId: '',
        reporterRole: 'PASSENGER',
        tripId: '',
        category: 'GENERAL',
        priority: 'MEDIUM',
        subject: '',
        description: '',
      });
      loadTickets();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRunDltSweep = async () => {
    try {
      const res = await adminFetch<any>('/api/v1/admin/compliance/dlt-sweep', { method: 'POST' });
      setCompliance(res);
      notify(
        `ตรวจสถานะภาษี/พ.ร.บ. ทั้งระบบเสร็จสิ้น (ระงับรถหมดอายุอัตโนมัติ ${res.expiredVehiclesLocked} คัน • ใกล้หมดอายุ 30 วัน ${res.expiringSoonCount} คัน)`,
      );
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {error && <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-bold">⚠️ {error}</div>}
      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" /> {toast}
        </div>
      )}

      {/* Top Action Bar: Trip Replay Inspector + DLT Auto-Compliance Sweep */}
      <div className="admin-glass rounded-3xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex-1 flex items-center gap-2">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={inspectTripId}
              onChange={(e) => setInspectTripId(e.target.value)}
              placeholder="ใส่รหัสทริป (Trip UUID) เพื่อเปิดดูไทม์ไลน์ + แชท (บันทึก Audit PDPA)"
              className="w-full bg-slate-950 border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-xs text-white font-mono"
            />
          </div>
          <button
            onClick={() => handleInspectTrip()}
            disabled={inspectLoading}
            className="px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-black text-xs shrink-0"
          >
            {inspectLoading ? 'กำลังค้นหา...' : '🔍 ตรวจสอบทริป & แชท'}
          </button>
        </div>

        <button
          onClick={handleRunDltSweep}
          className="px-4 py-2.5 rounded-xl bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/30 text-amber-300 font-black text-xs flex items-center gap-2 shrink-0"
        >
          <ShieldCheck className="w-4 h-4" />
          ตรวจสอบวันหมดอายุภาษี/พ.ร.บ. รถทั้งระบบ (Auto-Lock DLT)
        </button>
      </div>

      {compliance && (
        <div className="p-4 rounded-2xl bg-slate-950/90 border border-amber-400/30 text-xs space-y-1">
          <div className="font-black text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            ผลตรวจสอบมาตรฐานกรมการขนส่งทางบก (DLT Auto-Compliance Sweep)
          </div>
          <div className="text-slate-300">
            สั่งล็อกสิทธิ์รับงานอัตโนมัติรถที่ภาษี/พ.ร.บ. ขาดอายุ: <strong className="text-red-400">{compliance.expiredVehiclesLocked} คัน</strong> • รถที่กำลังจะหมดอายุภายใน 30 วัน: <strong className="text-amber-300">{compliance.expiringSoonCount} คัน</strong>
          </div>
        </div>
      )}

      {/* Trip Timeline & Audited Chat Inspector Result */}
      {tripReplay && (
        <div className="admin-glass rounded-3xl p-6 border border-sky-500/30 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-sky-300">
              📋 ผลตรวจสอบย้อนรอยทริป #{tripReplay.trip?.id?.slice(0, 8)} ({tripReplay.trip?.serviceType} • {tripReplay.trip?.status})
            </h3>
            <button onClick={() => setTripReplay(null)} className="text-slate-400 hover:text-white font-bold">
              ปิดหน้าต่าง ✕
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-2xl bg-slate-950 space-y-1.5 border border-white/5">
              <div className="font-black text-white">ข้อมูลเส้นทาง & ค่าโดยสาร (GP 0%)</div>
              <div className="text-slate-300">รับ: {tripReplay.trip?.pickupAddress || '-'}</div>
              <div className="text-slate-300">ส่ง: {tripReplay.trip?.destAddress || '-'}</div>
              <div className="text-emerald-400 font-mono font-bold">
                ค่าโดยสารคนขับ 100%: ฿{tripReplay.trip?.fare}
                {Number(tripReplay.trip?.creditsUsed) > 0 ? ` • แต้มระบบ: ${tripReplay.trip?.creditsUsed} แต้ม` : ' • สิทธิ์ GOZIPP Pass'}
              </div>
              <div className="text-slate-400">
                ผู้โดยสาร: {tripReplay.passenger?.name || '-'} ({tripReplay.passenger?.phone || '-'})
              </div>
              <div className="text-slate-400">
                คนขับ: {tripReplay.driver?.name || '-'} ({tripReplay.driver?.plate || '-'})
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-slate-950 space-y-2 border border-white/5">
              <div className="font-black text-white flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-emerald-400" /> ไทม์ไลน์สถานะทริป
              </div>
              {(tripReplay.timeline || []).map((step: any, i: number) => (
                <div key={i} className="flex items-start justify-between gap-2 text-[11px] border-b border-white/5 pb-1">
                  <span className="text-slate-200 font-bold">{step.stage}: {step.detail}</span>
                  <span className="text-slate-500 font-mono shrink-0">{new Date(step.timestamp).toLocaleTimeString('th-TH')}</span>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-2xl bg-slate-950 space-y-2 border border-white/5 max-h-[200px] overflow-y-auto admin-scrollbar">
              <div className="font-black text-white flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-amber-300" /> บันทึกแชทในทริป (PDPA Audited)
              </div>
              {(tripReplay.chatTranscript || []).length === 0 ? (
                <div className="text-slate-500 py-4 text-center">ไม่มีข้อความแชทในทริปนี้</div>
              ) : (
                tripReplay.chatTranscript.map((m: any) => (
                  <div key={m.id} className="p-2 rounded-xl bg-slate-900 text-[11px]">
                    <span className="font-black text-emerald-400">{m.sender_role}:</span>{' '}
                    <span className="text-slate-200">{m.message}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Grid: Open CS Ticket Form + SLA Ticket Queue */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form onSubmit={handleCreateTicket} className="admin-glass rounded-3xl p-6 space-y-3.5 text-xs">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <LifeBuoy className="w-4 h-4 text-emerald-400" />
            เปิดเคสช่วยเหลือ / ข้อพิพาทใหม่
          </h3>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-400 font-bold block mb-1">ประเภทผู้แจ้ง</label>
              <select
                value={newTicket.reporterRole}
                onChange={(e) => setNewTicket({ ...newTicket, reporterRole: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              >
                <option value="PASSENGER">ผู้โดยสาร</option>
                <option value="DRIVER">คนขับ</option>
              </select>
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">หมวดหมู่ปัญหา</label>
              <select
                value={newTicket.category}
                onChange={(e) => setNewTicket({ ...newTicket, category: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              >
                <option value="GENERAL">ทั่วไป / สอบถาม</option>
                <option value="LOST_ITEM">ลืมสิ่งของบนรถ</option>
                <option value="OVERCHARGE">เก็บค่าโดยสารไม่ตรงเกณฑ์</option>
                <option value="SAFETY">ความปลอดภัย / พฤติกรรม</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-400 font-bold block mb-1">รหัสผู้แจ้ง (UUID / เบอร์โทร)</label>
              <input
                required
                value={newTicket.reporterId}
                onChange={(e) => setNewTicket({ ...newTicket, reporterId: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-bold block mb-1">รหัสทริป (ถ้ามี)</label>
              <input
                value={newTicket.tripId}
                onChange={(e) => setNewTicket({ ...newTicket, tripId: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
          </div>

          <div>
            <label className="text-slate-400 font-bold block mb-1">หัวข้อเรื่องร้องเรียน</label>
            <input
              required
              value={newTicket.subject}
              onChange={(e) => setNewTicket({ ...newTicket, subject: e.target.value })}
              placeholder="เช่น ลืมกระเป๋าสตางค์สีดำบนรถแท็กซี่"
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="text-slate-400 font-bold block mb-1">รายละเอียด</label>
            <textarea
              rows={3}
              value={newTicket.description}
              onChange={(e) => setNewTicket({ ...newTicket, description: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
            />
          </div>

          <button type="submit" className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black">
            บันทึกเปิดตั๋วงานซัพพอร์ต
          </button>
        </form>

        <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-black text-white">คิวงานบริการลูกค้า (SLA Queue • {tickets.length} เคส)</h3>
            <div className="flex items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="bg-slate-950 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white"
              >
                <option value="ALL">ทุกสถานะ</option>
                <option value="OPEN">OPEN (รอรับเรื่อง)</option>
                <option value="INVESTIGATING">INVESTIGATING (กำลังตรวจสอบ)</option>
                <option value="RESOLVED">RESOLVED (ปิดเคสแล้ว)</option>
              </select>
              <button onClick={loadTickets} className="p-2 rounded-xl bg-white/5 text-white">
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {tickets.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500 bg-slate-950/60 rounded-2xl border border-white/5">
                ไม่มีรายการร้องเรียนค้างอยู่ในขณะนี้
              </div>
            ) : (
              tickets.map((t) => (
                <div key={t.id} className="p-4 rounded-2xl bg-slate-950/80 border border-white/5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-black text-emerald-400">{t.ticketNo}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-black ${
                          t.priority === 'HIGH' || t.priority === 'CRITICAL'
                            ? 'bg-red-500/20 text-red-300'
                            : 'bg-sky-500/15 text-sky-300'
                        }`}
                      >
                        {t.priority}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-white/5 text-slate-300 text-[10px] font-bold">{t.status}</span>
                    </div>
                    <span className="text-[10px] text-slate-500">{new Date(t.createdAt).toLocaleString('th-TH')}</span>
                  </div>

                  <div className="font-black text-white">{t.subject}</div>
                  {t.description && <p className="text-slate-400">{t.description}</p>}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/5">
                    <div className="text-[11px] text-slate-500">
                      ผู้แจ้ง: {t.reporterRole} #{t.reporterId.slice(0, 8)}
                      {t.refundedPoints > 0 ? ` • คืนแต้มชดเชยแล้ว ${t.refundedPoints} แต้ม` : ''}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {t.tripId && (
                        <button
                          onClick={() => {
                            setInspectTripId(t.tripId!);
                            void handleInspectTrip(t.tripId!);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-300 font-bold text-[11px]"
                        >
                          ดูทริป/แชท
                        </button>
                      )}
                      {t.status !== 'RESOLVED' && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setResolveModal({
                                ticket: t,
                                status: 'INVESTIGATING',
                                note: 'รับเรื่องแล้ว อยู่ระหว่างตรวจสอบหลักฐานทริป',
                                compensation: 0,
                                busy: false,
                              })
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 font-bold text-[11px]"
                          >
                            รับเรื่อง
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setResolveModal({
                                ticket: t,
                                status: 'RESOLVED',
                                note: 'ตรวจสอบหลักฐานทริปและติดต่อผู้ใช้เรียบร้อยแล้ว',
                                compensation: 0,
                                busy: false,
                              })
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{passOn ? 'ปิดเคส / ชดเชยวัน' : 'ปิดเคส / คืนแต้ม'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {resolveModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleConfirmResolveTicket} role="dialog" aria-modal="true" className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 sm:p-6 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-base font-bold text-white">
                  {resolveModal.status === 'RESOLVED' ? 'ปิดเคสช่วยเหลือ' : 'รับเรื่องตรวจสอบเคส'}
                </h4>
                <p className="font-mono text-emerald-400 mt-0.5">{resolveModal.ticket.ticketNo}</p>
              </div>
              <button
                type="button"
                onClick={() => setResolveModal(null)}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/5"
                aria-label="ปิด"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="text-slate-300 font-semibold block mb-1">บันทึกผลการดำเนินการ</label>
              <textarea
                rows={3}
                required
                value={resolveModal.note}
                onChange={(e) => setResolveModal({ ...resolveModal, note: e.target.value })}
                className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-white outline-none focus:border-emerald-500"
              />
            </div>

            {resolveModal.status === 'RESOLVED' && resolveModal.ticket.reporterRole === 'PASSENGER' && (
              <div>
                <label className="text-slate-300 font-semibold block mb-1">
                  {passOn ? 'ชดเชยวันใช้งาน GOZIPP Pass (0–90 วัน, ใส่ 0 หากไม่ชดเชย)' : 'คืนแต้มชดเชย (0 หากไม่คืนแต้ม)'}
                </label>
                <input
                  type="number"
                  min={0}
                  max={passOn ? 90 : 500}
                  value={resolveModal.compensation}
                  onChange={(e) =>
                    setResolveModal({ ...resolveModal, compensation: Math.max(0, parseInt(e.target.value, 10) || 0) })
                  }
                  className="h-10 w-full rounded-xl border border-white/10 bg-slate-950 px-3 text-emerald-400 font-mono font-bold outline-none focus:border-emerald-500"
                />
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={resolveModal.busy}
                className="flex-1 min-h-[42px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold disabled:opacity-50"
              >
                {resolveModal.busy ? 'กำลังบันทึก...' : 'ยืนยันดำเนินการ'}
              </button>
              <button
                type="button"
                disabled={resolveModal.busy}
                onClick={() => setResolveModal(null)}
                className="min-h-[42px] px-4 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 font-semibold"
              >
                ยกเลิก
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
