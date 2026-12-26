'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { Megaphone, Send, Pin, Users, CheckCircle2, RefreshCw } from 'lucide-react';
import { adminFetch } from '@/lib/adminApi';

interface BroadcastItem {
  id: string;
  title: string;
  body: string;
  targetAudience: string;
  targetProvince?: string;
  channel: string;
  isPinned: boolean;
  sentBy: string;
  recipientCount: number;
  createdAt: string;
}

export default function BroadcastCenterPanel() {
  const [items, setItems] = useState<BroadcastItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    title: '',
    body: '',
    targetAudience: 'ALL',
    targetProvince: 'สมุทรปราการ',
    channel: 'PUSH_WS',
    isPinned: false,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch<{ broadcasts: BroadcastItem[] }>('/api/v1/admin/broadcasts');
      setItems(Array.isArray(res?.broadcasts) ? res.broadcasts : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดประวัติประกาศไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.body.trim()) return;
    setSending(true);
    setError(null);
    try {
      await adminFetch('/api/v1/admin/broadcasts', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          targetProvince: form.targetAudience === 'PROVINCE' ? form.targetProvince : undefined,
        }),
      });
      setToast('ส่งประกาศแจ้งเตือนสด (Real-Time WebSocket & In-App) สำเร็จ');
      setTimeout(() => setToast(null), 4000);
      setForm({ ...form, title: '', body: '' });
      loadData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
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

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form onSubmit={handleSend} className="admin-glass rounded-3xl p-6 space-y-4 text-xs">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Megaphone className="w-5 h-5 text-emerald-400" />
            ส่งประกาศข่าวสาร & แจ้งเตือนด่วน
          </h3>

          <div>
            <label className="text-slate-400 font-bold block mb-1">กลุ่มผู้รับเป้าหมาย</label>
            <select
              value={form.targetAudience}
              onChange={(e) => setForm({ ...form, targetAudience: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
            >
              <option value="ALL">🌐 ผู้ใช้ทุกคน (คนขับ + ผู้โดยสาร)</option>
              <option value="DRIVERS">🛵 เฉพาะพาร์ทเนอร์คนขับ (วิน & แท็กซี่)</option>
              <option value="PASSENGERS">🙋 เฉพาะผู้โดยสาร</option>
              <option value="PROVINCE">📍 เฉพาะจังหวัดที่ระบุ</option>
            </select>
          </div>

          {form.targetAudience === 'PROVINCE' && (
            <div>
              <label className="text-slate-400 font-bold block mb-1">ระบุจังหวัดเป้าหมาย</label>
              <input
                value={form.targetProvince}
                onChange={(e) => setForm({ ...form, targetProvince: e.target.value })}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
              />
            </div>
          )}

          <div>
            <label className="text-slate-400 font-bold block mb-1">หัวข้อประกาศ</label>
            <input
              required
              placeholder="เช่น เปิดให้บริการนำร่อง จ.สมุทรปราการ อย่างเป็นทางการ!"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="text-slate-400 font-bold block mb-1">รายละเอียดข้อความ</label>
            <textarea
              required
              rows={4}
              placeholder="พิมพ์ข้อความแจ้งเตือนข่าวสาร โปรโมชัน หรือแจ้งเตือนสภาพอากาศ..."
              value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
              className="w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-white"
            />
          </div>

          <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-950 border border-white/5 cursor-pointer">
            <input
              type="checkbox"
              checked={form.isPinned}
              onChange={(e) => setForm({ ...form, isPinned: e.target.checked })}
            />
            <Pin className="w-3.5 h-3.5 text-amber-400" />
            <span className="text-slate-200 font-bold">ปักหมุดเป็นแบนเนอร์หน้าแรกของแอป</span>
          </label>

          <button
            type="submit"
            disabled={sending}
            className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black flex items-center justify-center gap-2"
          >
            <Send className="w-4 h-4" />
            {sending ? 'กำลังส่งประกาศ...' : 'ส่งประกาศสดทันที'}
          </button>
        </form>

        <div className="xl:col-span-2 admin-glass rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Users className="w-5 h-5 text-sky-400" />
              ประวัติการส่งประกาศ ({items.length})
            </h3>
            <button onClick={loadData} className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="space-y-3">
            {items.length === 0 ? (
              <div className="py-14 text-center text-xs text-slate-500 bg-slate-950/60 rounded-2xl border border-white/5">
                ยังไม่มีประวัติประกาศข่าวสาร
              </div>
            ) : (
              items.map((b) => (
                <div key={b.id} className="p-4 rounded-2xl bg-slate-950/80 border border-white/5 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {b.isPinned && <span className="px-2 py-0.5 rounded bg-amber-400/20 text-amber-300 text-[10px] font-black">PINNED</span>}
                      <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-black">
                        {b.targetAudience}{b.targetProvince ? ` (${b.targetProvince})` : ''}
                      </span>
                      <span className="font-black text-white">{b.title}</span>
                    </div>
                    <span className="text-[10px] text-slate-500">{new Date(b.createdAt).toLocaleString('th-TH')}</span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{b.body}</p>
                  <div className="text-[10px] text-slate-500">
                    ผู้ส่ง: {b.sentBy} • กลุ่มเป้าหมายประมาณ {b.recipientCount} บัญชี
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
