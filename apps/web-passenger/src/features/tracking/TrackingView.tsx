/**
 * TrackingView.tsx — Live Ride Tracking
 * Shows real-time driver location during an active trip, In-App Chat, and Post-Trip Rating
 */
'use client';
import React, { useState } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { useRideStore } from '../../stores/rideStore';
import { useUIStore } from '../../stores/uiStore';
import { useRide } from '../../hooks/useRide';
import { apiFetch } from '../../services/api';
import SOSButton from '@/components/SOSButton';
import ChatModal from '@/components/ChatModal';
import LiveShareCard from './LiveShareCard';
import PickupChangeSheet, { PICKUP_MAX_CHANGES } from './PickupChangeSheet';
import { MessageSquare, Phone, Star, CheckCircle2, ShieldCheck, Heart, Share2, Check, AlertTriangle, MapPin, Navigation } from 'lucide-react';
import { useT } from '@/lib/i18n';

const haversineKm = (aLat: number, aLng: number, bLat: number, bLng: number): number => {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
};

const formatDistance = (km: number) =>
  km < 1 ? `${Math.round(km * 1000)} ม.` : `${km.toFixed(1)} กม.`;

const RATING_TAGS = [
  'ขับขี่ปลอดภัย 🛵',
  'สุภาพเรียบร้อย ✨',
  'มาถึงรวดเร็ว ⚡',
  'สวมหมวกกันน็อก 🪖',
  'เส้นทางชำนาญ 🧭',
];

const TrackingView: React.FC = () => {
  const t = useT();
  const { activeDriver, myLocation, driverLocation, rideStatus, currentTripId, resetRide, offRouteAlert, pickup, boardingCode } = useRideStore();
  const { user } = useAuthStore();
  const { setToastMessage } = useUIStore();
  useRide();

  // Chat State
  const [showChatModal, setShowChatModal] = useState(false);
  const [showPickupChange, setShowPickupChange] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [isSharing, setIsSharing] = useState(false);

  const handleShareLiveTrip = async () => {
    if (!activeDriver || !currentTripId) return;

    setIsSharing(true);
    let shareUrl = typeof window !== 'undefined'
      ? `${window.location.origin}/track/${currentTripId}`
      : `https://gozipp.app/track/${currentTripId}`;

    try {
      const shareData = await apiFetch<{ token: string; expiresAt: string }>(
        `/api/v1/passenger/ride/${currentTripId}/share`,
        { method: 'POST' }
      );
      if (shareData?.token) {
        const origin = typeof window !== 'undefined' ? window.location.origin : 'https://gozipp.app';
        shareUrl = `${origin}/track/${shareData.token}`;
      }
    } catch (e) {
      // Fallback silently to direct trip URL
    } finally {
      setIsSharing(false);
    }

    const vehicleText = [activeDriver.brand, activeDriver.model, activeDriver.color ? `สี${activeDriver.color}` : ''].filter(Boolean).join(' ');
    const shareText = `🛡️ ติดตามการเดินทางของฉันบน GOZIPP (${isTaxiRide ? t('แท็กซี่') : t('วินมอเตอร์ไซค์')})\nคนขับ: ${activeDriver.name}\nทะเบียน: ${activeDriver.plate || '-'}${vehicleText ? ` (${vehicleText})` : ''}\nลิงก์ติดตามรถแบบสด: ${shareUrl}`;

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'GOZIPP – ลิงก์ติดตามการเดินทางแบบสด',
          text: shareText,
          url: shareUrl,
        });
        setToastMessage('✅ เปิดการแชร์การเดินทางแล้ว');
        return;
      } catch {
        // User cancelled or unsupported
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(`${shareText}\n${shareUrl}`);
        setShareCopied(true);
        setToastMessage('📋 คัดลอกลิงก์การเดินทางแล้ว ส่งเข้า LINE หรือ SMS ได้ทันที');
        setTimeout(() => setShareCopied(false), 3000);
      } catch {
        setToastMessage('ลิงก์: ' + shareUrl);
      }
    }
  };

  // Rating Modal State
  const [ratingScore, setRatingScore] = useState<number>(5);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [ratingComment, setRatingComment] = useState('');
  const [isSubmittingRating, setIsSubmittingRating] = useState(false);

  const isTripCompleted = rideStatus === 'COMPLETED';

  const toggleTag = (tag: string) => {
    setSelectedTags(prev =>
      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
    );
  };

  const handleSubmitRating = async () => {
    if (!currentTripId) {
      resetRide();
      return;
    }
    setIsSubmittingRating(true);
    try {
      const combinedNote = [
        ...selectedTags,
        ratingComment.trim(),
      ].filter(Boolean).join(' • ');

      await apiFetch(`/api/v1/passenger/ride/${currentTripId}/rate`, {
        method: 'POST',
        body: JSON.stringify({
          rating: ratingScore,
          note: combinedNote || undefined,
        }),
      });
      setToastMessage('⭐ ขอบคุณสำหรับคะแนนรีวิวของคุณครับ!');
    } catch (err: any) {
      console.warn('Rating submit error:', err);
      setToastMessage('ส่งคะแนนไม่สำเร็จ ขอบคุณที่ใช้บริการ GOZIPP');
    } finally {
      setIsSubmittingRating(false);
      resetRide();
    }
  };

  const handleSkipRating = () => {
    resetRide();
  };

  if (!activeDriver && !isTripCompleted) {
    return (
      <div className="flex items-center justify-center min-h-[60vh] text-center p-8">
        <div>
          <div className="text-5xl mb-4">🛵</div>
          <p className="text-slate-400 font-medium">{t('ไม่มีการเดินทางที่กำลังดำเนินการ')}</p>
        </div>
      </div>
    );
  }

  const isTaxiRide =
    activeDriver?.serviceType === 'TAXI' ||
    (activeDriver?.vehicleCategory && activeDriver.vehicleCategory !== 'MOTORCYCLE');

  const phaseConfig: Record<string, { label: string; icon: string; color: string }> = {
    ACCEPTED: {
      label: isTaxiRide ? t('รถแท็กซี่กำลังเดินทางมารับคุณ') : t('คนขับกำลังเดินทางมารับคุณ'),
      icon: isTaxiRide ? '🚕' : '🏍️',
      color: 'text-blue-700',
    },
    DRIVER_ARRIVED: {
      label: isTaxiRide ? t('รถแท็กซี่ถึงจุดรับแล้ว กรุณาตรวจสอบป้ายทะเบียนก่อนขึ้นรถ') : t('คนขับถึงจุดรับแล้ว'),
      icon: '📍',
      color: 'text-amber-700',
    },
    IN_PROGRESS: {
      label: t('กำลังเดินทางไปจุดหมาย'),
      icon: isTaxiRide ? '🚕' : '🛵',
      color: 'text-green-700',
    },
    COMPLETED: { label: t('การเดินทางเสร็จสมบูรณ์'), icon: '🏁', color: 'text-emerald-700' },
  };

  const phase = phaseConfig[rideStatus || 'ACCEPTED'] || phaseConfig.ACCEPTED;
  const stageIndex =
    rideStatus === 'COMPLETED' ? 3 : rideStatus === 'IN_PROGRESS' ? 3 : rideStatus === 'DRIVER_ARRIVED' ? 2 : 1;
  const waitingAt = pickup || myLocation;
  const driverDistKm =
    waitingAt && driverLocation
      ? haversineKm(driverLocation.lat, driverLocation.lng, waitingAt.lat, waitingAt.lng)
      : null;

  return (
    <div className="flex flex-col h-full bg-[#040d14] relative">
      {/* Clean Card Status & Shared GPS Handoff (Zero Real-time Map Tiles) */}
      <div className="relative isolate flex-1 min-h-0">
      <div className="h-full overflow-y-auto p-4 pb-24 sm:p-5 sm:pb-24 space-y-4 bg-gradient-to-b from-[#040d14] via-[#071622] to-[#091b27]">
        {offRouteAlert?.active && (
          <div
            role="alert"
            aria-live="assertive"
            className="bg-red-600 text-white rounded-2xl px-4 py-3 shadow-xl flex items-start gap-3"
          >
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <div className="font-black text-sm">{t('รถออกนอกเส้นทางที่แนะนำ')}</div>
              <div className="text-xs opacity-90 mt-0.5">
                ห่างจากเส้นทางประมาณ{' '}
                {offRouteAlert.distanceM && offRouteAlert.distanceM >= 1000
                  ? `${(offRouteAlert.distanceM / 1000).toFixed(1)} กม.`
                  : `${Math.round(offRouteAlert.distanceM || 0)} ม.`}{' '}
                • หากผิดปกติ กรุณาติดต่อคนขับหรือแจ้งปัญหา
              </div>
            </div>
            {activeDriver?.phone && (
              <a
                href={`tel:${activeDriver.phone}`}
                aria-label="โทรหาคนขับ"
                className="shrink-0 bg-white/20 hover:bg-white/30 rounded-lg px-3 py-2 text-xs font-black flex items-center gap-1"
              >
                <Phone className="w-3.5 h-3.5" aria-hidden="true" /> {t('โทร')}
              </a>
            )}
          </div>
        )}

        <div className="bg-white rounded-2xl p-4 shadow-lg space-y-4" role="status" aria-live="polite">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-2xl shrink-0">
              {phase.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className={`font-black text-base leading-snug ${phase.color}`}>{phase.label}</div>
              {driverDistKm !== null && rideStatus !== 'COMPLETED' && (
                <div className="text-xs font-semibold text-slate-600 mt-0.5 flex items-center gap-1">
                  <Navigation className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>คนขับอยู่ห่างประมาณ ~{formatDistance(driverDistKm)}</span>
                </div>
              )}
            </div>
          </div>

          {/* 4-stage trip progress stepper */}
          <div className="grid grid-cols-4 gap-1.5 text-xs font-bold">
            {['รับงานแล้ว', 'กำลังมารับ', 'ถึงจุดรับ', 'กำลังส่ง'].map((step, idx) => {
              const active = idx <= stageIndex;
              return (
                <div key={step} className="space-y-1">
                  <div className={`h-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-200'}`} />
                  <div className={`truncate ${active ? 'text-emerald-700' : 'text-slate-600'}`}>{step}</div>
                </div>
              );
            })}
          </div>
        </div>

        {rideStatus === 'DRIVER_ARRIVED' && boardingCode && (
          <section aria-label={t('รหัสขึ้นรถ')} className="rounded-2xl bg-[#00e58b] p-4 text-center text-[#041a12]">
            <div className="text-base font-bold">{t('บอกรหัสนี้กับคนขับ')}</div>
            <div aria-label={boardingCode.split('').join(' ')} className="my-1 text-6xl font-black leading-none tracking-[0.15em] tabular-nums">{boardingCode}</div>
            <p className="text-base font-bold">
              {t('ก่อนบอก เช็กทะเบียน')} {activeDriver?.plate}
              {activeDriver?.vestNumber ? ` ${t('และเบอร์เสื้อ')} ${activeDriver.vestNumber}` : ''} {t('ให้ตรงก่อน')}
            </p>
          </section>
        )}

        {/* The confirmed pickup: the only place the driver is guided to */}
        {pickup && rideStatus !== 'IN_PROGRESS' && !isTripCompleted && (
          <section aria-label={t('จุดรับ')} className="space-y-3 rounded-2xl border border-slate-700/70 bg-[#0e2433] p-4 text-slate-100">
            <div className="flex items-start gap-2">
              <MapPin aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#00e58b]" />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-slate-300">{t('จุดรับ')}</div>
                <div className="text-base font-bold leading-snug">{pickup.address || t('ตามหมุดที่เลือก')}</div>
                {pickup.note && <div className="mt-0.5 text-base text-amber-200">{pickup.note}</div>}
              </div>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${pickup.lat},${pickup.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-11 shrink-0 items-center text-sm font-bold text-sky-300 underline underline-offset-2"
              >
                {t('ดูหมุด')}
              </a>
            </div>
            {pickup.revision > 0 && (
              <p role="status" className={`text-base font-bold ${pickup.acked ? 'text-[#00e58b]' : 'text-amber-200'}`}>
                {pickup.acked ? t('คนขับเห็นจุดรับใหม่แล้ว') : t('แจ้งจุดรับใหม่แล้ว รอคนขับรับทราบ หากไม่ตอบ กรุณาโทรหาคนขับ')}
              </p>
            )}
            {rideStatus === 'ACCEPTED' && pickup.revision < PICKUP_MAX_CHANGES && (
              <button
                type="button"
                onClick={() => setShowPickupChange(true)}
                className="min-h-12 w-full rounded-2xl border border-[#00e58b]/60 text-base font-bold text-[#00e58b] active:scale-[0.98]"
              >
                {t('เปลี่ยนจุดรับ')}
              </button>
            )}
          </section>
        )}

        <LiveShareCard
          tripId={currentTripId}
          waiting={rideStatus === 'ACCEPTED' || rideStatus === 'DRIVER_ARRIVED'}
          near={rideStatus === 'DRIVER_ARRIVED' || (driverDistKm !== null && driverDistKm <= 0.5)}
        />
      </div>
        <SOSButton
          userId={user?.id || 'unknown'}
          userType="PASSENGER"
          tripId={currentTripId || undefined}
          currentLocation={myLocation}
          disabled={!currentTripId}
        />
      </div>

      {/* Driver & Vehicle Identification Card (License Plate, Color, Brand, Model) */}
      {activeDriver && (
        <div className="shrink-0 max-h-[65%] overflow-y-auto bg-white px-4 pt-3 pb-4 rounded-t-3xl shadow-[0_-6px_20px_rgba(0,0,0,0.1)] border-t border-slate-100">
          <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-4" />

          {/* Prominent License Plate & Vehicle Identification Banner */}
          <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5 mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-14 h-14 rounded-2xl flex items-center justify-center text-3xl border shrink-0 overflow-hidden ${
                  isTaxiRide
                    ? 'bg-amber-400/15 border-amber-400/50'
                    : 'bg-[#00e58b]/10 border-[#00e58b]/30'
                }`}
              >
                {activeDriver.profilePicUrl ? (
                  <img src={activeDriver.profilePicUrl} alt={activeDriver.name} className="w-full h-full object-cover" />
                ) : isTaxiRide ? (
                  '🚕'
                ) : (
                  '🛵'
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span className="text-xs text-slate-600 font-bold whitespace-nowrap">
                    {isTaxiRide ? t('พาร์ทเนอร์แท็กซี่') : t('พี่วินของคุณ')}
                  </span>
                  {activeDriver.approved && (
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded flex items-center gap-0.5 whitespace-nowrap">
                    <ShieldCheck className="w-3 h-3 text-emerald-600" />
                    {t('อนุมัติแล้ว')}
                  </span>
                  )}
                </div>
                <div className="text-lg font-black text-slate-900 truncate">{activeDriver.name}</div>
                {activeDriver.vestNumber && (
                  <div className="mt-0.5 inline-block rounded-lg bg-orange-500 px-2 py-0.5 text-base font-black text-slate-950">{t('เบอร์เสื้อ')} {activeDriver.vestNumber}</div>
                )}
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs text-amber-700 font-bold flex items-center gap-0.5">
                    <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                    {activeDriver.rating ? activeDriver.rating.toFixed(1) : t('ยังไม่มีคะแนน')}
                  </span>
                  {(activeDriver.brand || activeDriver.model || activeDriver.color) && (
                    <span className="text-xs font-bold text-slate-600 truncate">
                      • {[activeDriver.brand, activeDriver.model].filter(Boolean).join(' ')}
                      {activeDriver.color ? ` (สี${activeDriver.color})` : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Realistic High-Contrast Thai License Plate Box */}
            <div
              className={`shrink-0 px-3.5 py-2 rounded-xl border-2 text-center shadow-sm ${
                activeDriver.vehicleCategory === 'PRIVATE_CAR_FOR_HIRE'
                  ? 'bg-white border-slate-900 text-slate-950'
                  : 'bg-amber-400 border-slate-900 text-slate-950'
              }`}
              title="หมายเลขทะเบียนรถที่จะมารับคุณ"
            >
              <div className="text-xs font-extrabold uppercase tracking-wider opacity-80 leading-none mb-0.5">
                {t('ทะเบียนรถ')}
              </div>
              <div className="text-base sm:text-lg font-black font-mono tracking-tight leading-tight">
                {activeDriver.plate || t('ไม่ระบุ')}
              </div>
              <div className="text-xs font-bold leading-none mt-0.5 truncate max-w-[90px]">
                {activeDriver.province}
              </div>
            </div>
          </div>

          {/* Action Buttons: Phone Call + In-App Chat */}
          <div className="grid grid-cols-2 gap-3 mb-4">
            {activeDriver.phone ? (
              <a
                href={`tel:${activeDriver.phone}`}
                className="py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-2xl flex items-center justify-center gap-2 text-sm shadow-md transition-all active:scale-95"
              >
                <Phone className="w-4 h-4 text-[#00e58b]" />
                {t('โทรหาคนขับ')}
              </a>
            ) : (
              <div className="py-3 px-4 bg-slate-100 text-slate-400 font-bold rounded-2xl flex items-center justify-center text-xs">
                {t('ไม่มีเบอร์โทร')}
              </div>
            )}

            <button
              onClick={() => setShowChatModal(true)}
              className="py-3 px-4 bg-[#00e58b] hover:bg-[#00d075] text-[#041a12] font-black rounded-2xl flex items-center justify-center gap-2 text-sm shadow-lg shadow-[#00e58b]/20 transition-all active:scale-95"
            >
              <MessageSquare className="w-4 h-4" />
              {t('แชทกับคนขับ')}
            </button>
          </div>

          {/* Share Live Trip Button (Safety & Family Assurance) */}
          <button
            onClick={handleShareLiveTrip}
            className="w-full py-2.5 px-4 bg-slate-50 hover:bg-slate-100 text-slate-800 font-bold rounded-2xl flex items-center justify-center gap-2 text-sm transition-all active:scale-98 border border-slate-200"
          >
            {shareCopied ? (
              <>
                <Check className="w-4 h-4 text-emerald-600" />
                <span className="text-emerald-700">{t('คัดลอกลิงก์ติดตามสดแล้ว (ส่งเข้า LINE ได้ทันที)')}</span>
              </>
            ) : (
              <>
                <Share2 className="w-4 h-4 text-blue-600" />
                <span>{t('แชร์การเดินทางให้คนใกล้ตัว')}</span>
              </>
            )}
          </button>

        </div>
      )}

      {showPickupChange && currentTripId && pickup && rideStatus === 'ACCEPTED' && (
        <PickupChangeSheet
          tripId={currentTripId}
          pickup={pickup}
          onClose={() => setShowPickupChange(false)}
          onChanged={() => {
            setShowPickupChange(false);
            setToastMessage(t('เปลี่ยนจุดรับแล้ว กำลังแจ้งคนขับ'));
          }}
        />
      )}

      {/* In-App Chat Modal */}
      {currentTripId && activeDriver && (
        <ChatModal
          isOpen={showChatModal}
          onClose={() => setShowChatModal(false)}
          tripId={currentTripId}
          myId={user?.id || 'passenger'}
          myType="PASSENGER"
          counterpartName={activeDriver.name}
        />
      )}

      {/* Post-Trip Rating Modal */}
      {isTripCompleted && (
        <div className="absolute inset-0 z-[600] bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-300">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl p-6 w-full max-w-sm space-y-5 shadow-2xl text-center border border-slate-100">
            <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mx-auto text-3xl border border-emerald-100">
              🎉
            </div>

            <div>
              <h3 className="text-xl font-black text-slate-900 tracking-tight">{t('ถึงจุดหมายเรียบร้อยแล้ว!')}</h3>
              <p className="text-xs text-slate-500 mt-1">{t('ขอบคุณที่เดินทางกับ GOZIPP กรุณาให้คะแนนพี่วินของคุณ')}</p>
            </div>

            {activeDriver && (
              <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 flex items-center justify-between text-left">
                <div>
                  <div className="text-sm font-black text-slate-900">{activeDriver.name}</div>
                  <div className="text-xs text-slate-500 font-mono">{activeDriver.plate}</div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded-md">
                    {t('สำเร็จแล้ว')}
                  </span>
                </div>
              </div>
            )}

            {/* 5-Star Interactive Rating Selector */}
            <div className="py-2">
              <div className="flex justify-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRatingScore(star)}
                    aria-label={`${star} ดาว`}
                    aria-pressed={ratingScore === star}
                    className="p-1 hover:scale-125 transition-transform active:scale-95"
                  >
                    <Star
                      className={`w-9 h-9 ${
                        star <= ratingScore
                          ? 'fill-amber-400 text-amber-400 drop-shadow'
                          : 'text-slate-200'
                      }`}
                    />
                  </button>
                ))}
              </div>
              <div className="text-xs font-bold text-amber-800 mt-2">
                {ratingScore === 5 ? t('ยอดเยี่ยมมาก ⭐⭐⭐⭐⭐') : ratingScore === 4 ? t('ดีมาก ⭐⭐⭐⭐') : ratingScore === 3 ? t('พอใช้ ⭐⭐⭐') : t('ต้องปรับปรุง')}
              </div>
            </div>

            {/* Quick Compliment Tags */}
            <div className="flex flex-wrap gap-1.5 justify-center">
              {RATING_TAGS.map((tag) => {
                const isSelected = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
                      isSelected
                        ? 'bg-[#00e58b] text-[#041a12] shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>

            {/* Comment Input */}
            <textarea
              value={ratingComment}
              onChange={(e) => setRatingComment(e.target.value)}
              placeholder="เขียนข้อความขอบคุณหรือข้อเสนอแนะเพิ่มเติม..."
              rows={2}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-800 outline-none focus:border-[#00e58b] focus:ring-1 focus:ring-[#00e58b]"
            />

            {/* Submit & Skip Actions */}
            <div className="space-y-2 pt-2">
              <button
                onClick={handleSubmitRating}
                disabled={isSubmittingRating}
                className="w-full py-3.5 bg-slate-900 hover:bg-slate-800 text-white font-black rounded-2xl text-sm shadow-xl active:scale-98 transition-all disabled:opacity-50"
              >
                {isSubmittingRating ? t('กำลังส่งคะแนน...') : t('ส่งคะแนนรีวิว (Submit)')}
              </button>
              <button
                onClick={handleSkipRating}
                className="w-full py-2.5 text-slate-600 font-bold text-sm transition-colors"
              >
                {t('ข้ามขั้นตอนนี้')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TrackingView;
