'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Download, Share2, X } from 'lucide-react';
import { API_BASE_URL } from '../../constants';
import { useAuthStore } from '../../stores/authStore';
import { notify } from './feedback';

interface Invite {
  code: string;
  pointsBalance: number;
  pointsPerPassenger: number;
  invited: number;
  completed: number;
  reviewing: number;
}

const linkFor = (code: string) => `https://gozipp.app/passenger?ref=${code}`;

/** The driver's own QR: passengers who scan it get this driver as a regular, and new ones count as invited. */
export default function InviteSheet({ onClose }: { onClose: () => void }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [qr, setQr] = useState<{ blob: Blob; url: string } | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/driver/referral`, {
        headers: { Authorization: `Bearer ${useAuthStore.getState().token || ''}` },
      });
      if (!res.ok) throw new Error(String(res.status));
      const data: Invite = await res.json();
      setInvite(data);
      const image = await fetch(`${API_BASE_URL}/api/v1/public/qr/invite.png?ref=${encodeURIComponent(data.code)}`);
      if (!image.ok) throw new Error(String(image.status));
      const blob = await image.blob();
      setQr({ blob, url: URL.createObjectURL(blob) });
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => () => { if (qr) URL.revokeObjectURL(qr.url); }, [qr]);

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(done);
    } catch {
      notify('คัดลอกไม่ได้ กรุณาจดรหัสแทน', 'error');
    }
  };

  const share = async () => {
    if (!invite) return;
    const url = linkFor(invite.code);
    if (!navigator.share) return copy(url, 'คัดลอกลิงก์แล้ว');
    try {
      await navigator.share({ title: 'GOZIPP', text: `เรียกรถกับคนขับคนนี้ผ่าน GOZIPP รหัส ${invite.code}`, url });
    } catch (err: any) {
      if (err?.name !== 'AbortError') await copy(url, 'คัดลอกลิงก์แล้ว');
    }
  };

  const save = () => {
    if (!qr || !invite) return;
    const link = document.createElement('a');
    link.href = qr.url;
    link.download = `gozipp-qr-${invite.code}.png`;
    link.click();
    notify('บันทึกรูป QR แล้ว');
  };

  const showPoints = !!invite && (invite.pointsPerPassenger > 0 || invite.pointsBalance > 0);
  const stats: [string, number][] = invite
    ? [['สมัครแล้ว', invite.invited], ['เที่ยวแรกแล้ว', invite.completed], ...(showPoints ? [['แต้มสะสม', invite.pointsBalance] as [string, number]] : [])]
    : [];
  const button = 'flex min-h-14 items-center justify-center gap-2 rounded-2xl px-4 text-lg font-bold active:scale-[0.98] disabled:opacity-50';

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="invite-title" className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex shrink-0 items-center justify-between px-4 py-2">
        <h2 id="invite-title" className="text-2xl font-black">QR ชวนผู้โดยสาร</h2>
        <button type="button" onClick={onClose} aria-label="ปิด" className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 active:scale-95">
          <X aria-hidden="true" className="h-6 w-6" />
        </button>
      </div>

      <div className="mx-auto min-h-0 w-full max-w-md flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        <div className="rounded-3xl bg-white p-5 text-center text-slate-900">
          <div className="mx-auto flex aspect-square w-full max-w-[240px] items-center justify-center">
            {qr && invite ? (
              <img src={qr.url} alt={`QR รหัส ${invite.code}`} className="h-full w-full" />
            ) : failed ? (
              <div role="alert" className="space-y-3">
                <p className="text-base text-slate-700">โหลด QR ไม่ได้ กรุณาตรวจสอบสัญญาณ</p>
                <button type="button" onClick={() => void load()} className="min-h-12 rounded-2xl bg-slate-900 px-6 text-lg font-bold text-white">ลองใหม่</button>
              </div>
            ) : (
              <p role="status" className="text-base text-slate-600">กำลังโหลด...</p>
            )}
          </div>
          {invite && (
            <button type="button" onClick={() => void copy(invite.code, 'คัดลอกรหัสแล้ว')} aria-label={`คัดลอกรหัส ${invite.code}`} className="mx-auto mt-2 flex min-h-12 items-center gap-3 rounded-2xl px-4 active:bg-slate-100">
              <span className="text-3xl font-black tracking-wider tabular-nums">{invite.code}</span>
              <Copy aria-hidden="true" className="h-5 w-5 text-slate-600" />
            </button>
          )}
        </div>

        <p className="text-center text-base text-slate-300">
          ผู้โดยสารสแกนแล้วคุณจะเป็นคนขับประจำของเขา
          {!!invite && invite.pointsPerPassenger > 0 && (
            <> คนที่สมัครใหม่นั่งเที่ยวแรกจบ คุณได้ <strong className="text-emerald-400">{invite.pointsPerPassenger.toLocaleString()} แต้ม</strong></>
          )}
        </p>

        {stats.length > 0 && (
          <dl className={`grid gap-2 ${showPoints ? 'grid-cols-3' : 'grid-cols-2'}`}>
            {stats.map(([label, value]) => (
              <div key={label} className="flex flex-col-reverse rounded-2xl border border-slate-800 bg-slate-900 p-3 text-center">
                <dt className="text-sm text-slate-300">{label}</dt>
                <dd className="text-2xl font-black tabular-nums">{value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
        )}
        {!!invite?.reviewing && (
          <p className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-base text-amber-200">
            {invite.reviewing} คนนั่งเที่ยวแรกกับคุณเอง ทีมงานกำลังตรวจก่อนให้แต้ม
          </p>
        )}
      </div>

      <div className="mx-auto grid w-full max-w-md shrink-0 grid-cols-2 gap-3 px-4 pb-4 pt-2">
        <button type="button" onClick={save} disabled={!qr} className={`${button} border border-slate-700 bg-slate-800`}>
          <Download aria-hidden="true" className="h-5 w-5" /> บันทึกรูป
        </button>
        <button type="button" onClick={() => void share()} disabled={!invite} className={`${button} bg-emerald-400 text-slate-950`}>
          <Share2 aria-hidden="true" className="h-5 w-5" /> แชร์ลิงก์
        </button>
      </div>
    </div>
  );
}
