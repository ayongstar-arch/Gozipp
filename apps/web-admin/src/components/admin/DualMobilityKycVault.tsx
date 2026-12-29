'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  UserCheck,
  UserX,
  Car,
  Bike,
  FileText,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
  RotateCw,
  ExternalLink,
  AlertTriangle,
  RefreshCw,
  X,
  CheckCircle2,
  Lock,
  Calendar,
} from 'lucide-react';
import { adminFetch, resolvePresignedDocumentUrl } from '@/lib/adminApi';

interface PendingDriver {
  id: string;
  name: string;
  phone: string;
  plate: string;
  nickname?: string;
  lineId?: string;
  documents?: any[];
  createdAt?: string;
}

interface VehicleDoc {
  id: string;
  type: string;
  fileUrl: string;
  verificationStatus: string;
  rejectionReason?: string;
  expiryDate?: string;
}

interface VehicleItem {
  id: string;
  driverId: string;
  driverName: string;
  driverPhone: string;
  category: 'MOTORCYCLE' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE';
  serviceType: 'MOTO' | 'TAXI';
  plate: string;
  province: string;
  brand: string;
  model: string;
  color: string;
  year?: number;
  passengerCapacity: number;
  verificationStatus: string;
  rejectionReason?: string;
  taxExpiryDate?: string;
  insuranceExpiryDate?: string;
  daysUntilTaxExpiry?: number | null;
  daysUntilInsuranceExpiry?: number | null;
  isTaxExpired: boolean;
  isInsuranceExpired: boolean;
  documents: VehicleDoc[];
  createdAt?: string;
}

interface DocViewerState {
  title: string;
  ownerName: string;
  rawKey: string;
  resolvedUrl: string;
  expiresInSeconds: number;
  isPrivateVault: boolean;
  loading: boolean;
  error?: string;
  driverId?: string;
  docType?: string;
}

const DOC_LABELS: Record<string, string> = {
  ID: 'บัตรประจำตัวประชาชน',
  ID_CARD: 'บัตรประจำตัวประชาชน',
  LICENSE: 'ใบอนุญาตขับขี่สาธารณะ',
  PUBLIC_LICENSE: 'ใบอนุญาตขับขี่สาธารณะ',
  VEHICLE: 'ภาพถ่ายยานพาหนะ',
  PLATE: 'ภาพถ่ายป้ายทะเบียน',
  SELFIE: 'ภาพถ่ายใบหน้าคู่บัตร',
  VEHICLE_REGISTRATION: 'เล่มทะเบียนรถ (ป้ายเหลือง/รย.18)',
  COMPULSORY_INSURANCE: 'พ.ร.บ. คุ้มครองผู้ประสบภัย',
  VOLUNTARY_INSURANCE: 'ประกันภัยรถยนต์ภาคสมัครใจ',
  TAXI_METER_CERT: 'ใบรับรองการตรวจมิเตอร์ ขบ.',
  DLT_INSPECTION_CERT: 'ใบตรวจสภาพรถกรมการขนส่งฯ',
  TAXI_SIGN_PERMIT: 'ใบอนุญาตป้ายไฟแท็กซี่',
  VEHICLE_FRONT: 'รูปถ่ายหน้ารถ',
  VEHICLE_SIDE: 'รูปถ่ายด้านข้างรถ',
  VEHICLE_INSIDE: 'รูปถ่ายห้องโดยสาร',
};

export default function DualMobilityKycVault() {
  const [subTab, setSubTab] = useState<'DRIVERS' | 'VEHICLES'>('VEHICLES');
  const [pendingDrivers, setPendingDrivers] = useState<PendingDriver[]>([]);
  const [vehicles, setVehicles] = useState<VehicleItem[]>([]);
  const [vehStatus, setVehStatus] = useState<string>('PENDING');
  const [vehCategory, setVehCategory] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // PDPA Presigned Document Viewer
  const [docModal, setDocModal] = useState<DocViewerState | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (vehStatus !== 'ALL') q.set('status', vehStatus);
      if (vehCategory !== 'ALL') q.set('category', vehCategory);
      if (search.trim()) q.set('search', search.trim());

      const [drvRes, vehRes] = await Promise.all([
        adminFetch<PendingDriver[]>('/api/v1/admin/drivers/pending'),
        adminFetch<{ vehicles: VehicleItem[] }>(`/api/v1/admin/vehicles?${q.toString()}`),
      ]);
      setPendingDrivers(Array.isArray(drvRes) ? drvRes : []);
      setVehicles(Array.isArray(vehRes?.vehicles) ? vehRes.vehicles : []);
    } catch (e: any) {
      setError(e?.message || 'โหลดรายการตรวจสอบเอกสารไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, [vehStatus, vehCategory, search]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const openDocument = async (title: string, ownerName: string, rawKey: string, driverId?: string, docType?: string) => {
    setZoom(1);
    setRotation(0);
    setDocModal({
      title,
      ownerName,
      rawKey,
      resolvedUrl: '',
      expiresInSeconds: 900,
      isPrivateVault: rawKey?.startsWith('s3://') || rawKey?.startsWith('/uploads/'),
      loading: true,
      driverId,
      docType,
    });

    try {
      const res = await resolvePresignedDocumentUrl(rawKey);
      setDocModal((prev) =>
        prev
          ? {
              ...prev,
              resolvedUrl: res.url,
              expiresInSeconds: res.expiresInSeconds,
              isPrivateVault: res.isPrivateVault,
              loading: false,
            }
          : null,
      );
    } catch (e: any) {
      setDocModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: e?.message || 'ไม่สามารถสร้างลิงก์ PDPA Presigned URL ได้',
            }
          : null,
      );
    }
  };

  const handleApproveDriver = async (driverId: string, name: string) => {
    try {
      await adminFetch('/api/v1/admin/drivers/approve', {
        method: 'POST',
        body: JSON.stringify({ driverId }),
      });
      notify(`อนุมัติคนขับ "${name}" เข้าระบบเรียบร้อยแล้ว`);
      fetchAll();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRejectDriver = async (driverId: string, name: string) => {
    const reason = window.prompt(`ระบุเหตุผลการปฏิเสธคนขับ "${name}":`, 'เอกสารไม่ชัดเจน / ไม่ครบถ้วนตามเกณฑ์ ขบ.');
    if (!reason) return;
    try {
      await adminFetch('/api/v1/admin/drivers/reject', {
        method: 'POST',
        body: JSON.stringify({ driverId, reason }),
      });
      notify(`ปฏิเสธคำขอของ "${name}" เรียบร้อยแล้ว`);
      fetchAll();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRequestReupload = async (driverId: string, docType: string) => {
    const reason = window.prompt('ระบุสิ่งที่ต้องแก้ไขเพื่อให้อัปโหลดเอกสารใหม่:', 'ภาพเบลอ กรุณาถ่ายใหม่ให้เห็นเลขใบขับขี่ชัดเจน');
    if (!reason) return;
    try {
      await adminFetch('/api/v1/admin/drivers/reupload', {
        method: 'POST',
        body: JSON.stringify({ driverId, documentType: docType, reason }),
      });
      notify(`ส่งคำขอให้อัปโหลดเอกสาร ${docType} ใหม่แล้ว`);
      setDocModal(null);
      fetchAll();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleVerifyVehicle = async (v: VehicleItem) => {
    try {
      const res = await adminFetch<{ message: string }>(`/api/v1/admin/vehicles/${v.id}/verify`, {
        method: 'POST',
      });
      notify(res.message || `อนุมัติรถ ${v.plate} สำเร็จ`);
      fetchAll();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRejectVehicle = async (v: VehicleItem) => {
    const reason = window.prompt(`ระบุเหตุผลปฏิเสธรถ "${v.plate}":`, 'พ.ร.บ. / ภาษีหมดอายุ หรือใบรับรองมิเตอร์ไม่ถูกต้อง');
    if (!reason) return;
    try {
      await adminFetch(`/api/v1/admin/vehicles/${v.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      notify(`ปฏิเสธรถ ${v.plate} เรียบร้อยแล้ว`);
      fetchAll();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const isPdf = (url: string) => url.toLowerCase().includes('.pdf');

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Header Switcher */}
      <div className="admin-glass rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 bg-slate-950 p-1 rounded-xl border border-white/5 text-xs font-bold">
          <button
            onClick={() => setSubTab('VEHICLES')}
            className={`px-4 py-2 rounded-lg flex items-center gap-2 transition-all ${
              subTab === 'VEHICLES'
                ? 'bg-emerald-500 text-slate-950 font-black'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Car className="w-4 h-4" />
            <span>ตรวจรถแท็กซี่ & วิน (DLT Multi-Vehicle)</span>
            <span className="px-1.5 py-0.5 rounded-full bg-black/20 text-[10px]">{vehicles.length}</span>
          </button>
          <button
            onClick={() => setSubTab('DRIVERS')}
            className={`px-4 py-2 rounded-lg flex items-center gap-2 transition-all ${
              subTab === 'DRIVERS'
                ? 'bg-emerald-500 text-slate-950 font-black'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <UserCheck className="w-4 h-4" />
            <span>ตรวจตัวตนคนขับใหม่ (Driver Onboarding)</span>
            <span className="px-1.5 py-0.5 rounded-full bg-black/20 text-[10px]">{pendingDrivers.length}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-[11px] font-bold text-emerald-400">
            <Lock className="w-3.5 h-3.5" />
            PDPA Private S3 Presigned Vault (15m TTL)
          </span>
          <button
            onClick={fetchAll}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-white flex items-center gap-1.5 border border-white/10"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            รีเฟรช
          </button>
        </div>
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

      {/* SUBTAB 1: MULTI-VEHICLE DLT VERIFICATION (MOTO + TAXI) */}
      {subTab === 'VEHICLES' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาป้ายทะเบียน, ยี่ห้อ, ชื่อคนขับ, เบอร์โทร..."
              className="w-full sm:flex-1 min-w-0 sm:min-w-[240px] bg-slate-900 border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white focus:outline-none focus:border-emerald-500"
            />
            <select
              value={vehCategory}
              onChange={(e) => setVehCategory(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs font-bold text-white"
            >
              <option value="ALL">ทุกประเภทรถ</option>
              <option value="PUBLIC_TAXI">🚕 แท็กซี่สาธารณะ (ป้ายเหลือง)</option>
              <option value="PRIVATE_CAR_FOR_HIRE">🚘 รถยนต์รับจ้าง รย.18</option>
              <option value="MOTORCYCLE">🛵 จักรยานยนต์สาธารณะ (วิน)</option>
            </select>
            <select
              value={vehStatus}
              onChange={(e) => setVehStatus(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs font-bold text-white"
            >
              <option value="PENDING">รอตรวจสอบ (PENDING)</option>
              <option value="LEGACY_REVIEW">รอตรวจโอนย้าย (LEGACY)</option>
              <option value="VERIFIED">อนุมัติแล้ว (VERIFIED)</option>
              <option value="REJECTED">ปฏิเสธ (REJECTED)</option>
              <option value="ALL">ทั้งหมด</option>
            </select>
          </div>

          {loading ? (
            <div className="admin-glass rounded-3xl p-16 text-center text-slate-400 text-xs">กำลังโหลดรายการยานพาหนะจากฐานข้อมูล...</div>
          ) : vehicles.length === 0 ? (
            <div className="admin-glass rounded-3xl p-16 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500/40 mx-auto" />
              <div className="text-sm font-black text-white">ไม่มีรายการยานพาหนะตามเงื่อนไขที่เลือก</div>
              <div className="text-xs text-slate-500">เมื่อคนขับเพิ่มรถแท็กซี่หรือวินมอเตอร์ไซค์ใหม่ ระบบจะส่งมาตรวจที่หน้านี้ทันที</div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {vehicles.map((v) => {
                const isTaxi = v.serviceType === 'TAXI';
                return (
                  <div
                    key={v.id}
                    className="admin-glass rounded-3xl p-5 space-y-4 border border-white/10 hover:border-emerald-500/30 transition-all"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                            isTaxi
                              ? 'bg-amber-400/10 border-amber-400/30 text-amber-300'
                              : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                          }`}
                        >
                          {isTaxi ? <Car className="w-6 h-6" /> : <Bike className="w-6 h-6" />}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-black text-white text-base font-mono">{v.plate}</span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-white/5 text-slate-300">
                              {v.province}
                            </span>
                          </div>
                          <div className="text-xs text-slate-400">
                            {v.brand} {v.model} ({v.color}{v.year ? ` • ${v.year}` : ''})
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            คนขับ: <strong className="text-slate-300">{v.driverName}</strong> ({v.driverPhone})
                          </div>
                        </div>
                      </div>

                      <div className="text-right space-y-1">
                        <span
                          className={`inline-block text-[10px] font-black px-2.5 py-1 rounded-full ${
                            v.verificationStatus === 'VERIFIED'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : v.verificationStatus === 'REJECTED'
                              ? 'bg-red-500/15 text-red-400'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {v.verificationStatus}
                        </span>
                        <div className="text-[10px] font-bold text-slate-500">{v.category}</div>
                      </div>
                    </div>

                    {/* DLT Compliance Expiry Dates */}
                    <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                      <div
                        className={`p-2.5 rounded-xl border flex items-center justify-between ${
                          v.isTaxExpired
                            ? 'bg-red-500/10 border-red-500/30 text-red-300'
                            : v.daysUntilTaxExpiry !== null && v.daysUntilTaxExpiry !== undefined && v.daysUntilTaxExpiry <= 30
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                            : 'bg-slate-950/60 border-white/5 text-slate-300'
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 opacity-70" /> ภาษีรถ:
                        </span>
                        <span className="font-mono font-bold">
                          {v.taxExpiryDate ? new Date(v.taxExpiryDate).toLocaleDateString('th-TH') : 'ยังไม่ระบุ'}
                        </span>
                      </div>

                      <div
                        className={`p-2.5 rounded-xl border flex items-center justify-between ${
                          v.isInsuranceExpired
                            ? 'bg-red-500/10 border-red-500/30 text-red-300'
                            : v.daysUntilInsuranceExpiry !== null && v.daysUntilInsuranceExpiry !== undefined && v.daysUntilInsuranceExpiry <= 30
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                            : 'bg-slate-950/60 border-white/5 text-slate-300'
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 opacity-70" /> พ.ร.บ.:
                        </span>
                        <span className="font-mono font-bold">
                          {v.insuranceExpiryDate ? new Date(v.insuranceExpiryDate).toLocaleDateString('th-TH') : 'ยังไม่ระบุ'}
                        </span>
                      </div>
                    </div>

                    {/* Attached Vehicle Documents (PDPA Presigned) */}
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-black text-slate-500 uppercase tracking-wider">
                        เอกสารรถ ({v.documents.length} รายการ)
                      </div>
                      {v.documents.length === 0 ? (
                        <div className="text-[11px] text-slate-500 bg-slate-950/50 rounded-xl p-2.5 border border-white/5">
                          ยังไม่มีเอกสารแนบสำหรับรถคันนี้
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {v.documents.map((doc) => (
                            <button
                              key={doc.id}
                              onClick={() =>
                                openDocument(
                                  DOC_LABELS[doc.type] || doc.type,
                                  `${v.driverName} (${v.plate})`,
                                  doc.fileUrl,
                                )
                              }
                              className="flex items-center justify-between p-2 rounded-xl bg-slate-950/80 border border-white/5 hover:border-emerald-500/40 text-left text-xs transition-all"
                            >
                              <span className="flex items-center gap-1.5 truncate text-slate-300">
                                <FileText className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span className="truncate">{DOC_LABELS[doc.type] || doc.type}</span>
                              </span>
                              <span className="text-[10px] font-bold text-emerald-400 ml-2 shrink-0">เปิดดู</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {v.rejectionReason && (
                      <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-[11px] text-red-300">
                        เหตุผลปฏิเสธล่าสุด: {v.rejectionReason}
                      </div>
                    )}

                    {/* Action Buttons */}
                    <div className="grid grid-cols-2 gap-3 pt-3 border-t border-white/5">
                      <button
                        onClick={() => handleRejectVehicle(v)}
                        className="py-2.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 font-bold text-xs flex items-center justify-center gap-1.5"
                      >
                        <UserX className="w-3.5 h-3.5" /> ปฏิเสธรถ
                      </button>
                      <button
                        onClick={() => handleVerifyVehicle(v)}
                        className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-500/15"
                      >
                        <UserCheck className="w-3.5 h-3.5" /> อนุมัติ & เปิดสิทธิ์ {v.serviceType}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 2: DRIVER ONBOARDING KYC */}
      {subTab === 'DRIVERS' && (
        <div className="space-y-4">
          {loading ? (
            <div className="admin-glass rounded-3xl p-16 text-center text-slate-400 text-xs">กำลังโหลดคำขอสมัครคนขับ...</div>
          ) : pendingDrivers.length === 0 ? (
            <div className="admin-glass rounded-3xl p-16 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500/40 mx-auto" />
              <div className="text-sm font-black text-white">ไม่มีคนขับค้างอนุมัติในระบบขณะนี้</div>
              <div className="text-xs text-slate-500">คำขอสมัครคนขับใหม่ทั้งหมดได้รับการพิจารณาแล้ว</div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
              {pendingDrivers.map((d) => {
                const docs: any[] = Array.isArray(d.documents) ? d.documents : [];
                return (
                  <div key={d.id} className="admin-glass rounded-3xl p-5 flex flex-col justify-between space-y-4">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="font-black text-white text-base">{d.name || 'พาร์ทเนอร์คนขับ'}</h4>
                          <div className="text-xs text-slate-400 font-mono mt-0.5">{d.phone}</div>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 text-[11px] font-mono font-bold">
                          {d.plate || 'ยังไม่ระบุทะเบียน'}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[10px] font-black uppercase text-slate-500">
                          เอกสารยืนยันตัวตน ({docs.length} ฉบับ)
                        </div>
                        {docs.length === 0 ? (
                          <div className="text-[11px] text-amber-400/80 bg-amber-500/5 border border-amber-500/15 rounded-xl p-2.5">
                            ผู้สมัครยังไม่ได้อัปโหลดเอกสารแนบ
                          </div>
                        ) : (
                          docs.map((doc: any, idx: number) => {
                            const docKey = doc.url || doc.file_url || '';
                            const docType = doc.type || doc.document_type || `DOC-${idx + 1}`;
                            return (
                              <button
                                key={doc.id || idx}
                                onClick={() =>
                                  openDocument(DOC_LABELS[docType] || docType, d.name, docKey, d.id, docType)
                                }
                                className="w-full flex items-center justify-between p-2 rounded-xl bg-slate-950/80 border border-white/5 hover:border-emerald-500/40 text-xs transition-all"
                              >
                                <span className="flex items-center gap-2 truncate text-slate-300">
                                  <FileText className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                  <span className="truncate">{DOC_LABELS[docType] || docType}</span>
                                </span>
                                <span className="text-[11px] font-bold text-emerald-400 ml-2 shrink-0">
                                  เปิดดู (PDPA)
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-white/5">
                      <button
                        onClick={() => handleRejectDriver(d.id, d.name)}
                        className="py-2.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 font-bold text-xs flex items-center justify-center gap-1"
                      >
                        <UserX className="w-3.5 h-3.5" /> ปฏิเสธ
                      </button>
                      <button
                        onClick={() => handleApproveDriver(d.id, d.name)}
                        className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1"
                      >
                        <UserCheck className="w-3.5 h-3.5" /> อนุมัติทันที
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PDPA AWS S3 PRESIGNED DOCUMENT VIEWER MODAL */}
      {docModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-white/15 rounded-3xl max-w-3xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            {/* Modal Header */}
            <div className="p-5 border-b border-white/10 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="font-black text-white text-base">{docModal.title}</h4>
                  {docModal.isPrivateVault && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                      <Lock className="w-3 h-3" />
                      AWS S3 Private • หมดอายุใน {Math.round(docModal.expiresInSeconds / 60)} นาที
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-0.5">เจ้าของเอกสาร: {docModal.ownerName}</p>
              </div>
              <button
                onClick={() => setDocModal(null)}
                className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Image / PDF Viewport */}
            <div className="flex-1 bg-slate-950 p-3 sm:p-6 overflow-auto flex items-center justify-center min-h-[260px] sm:min-h-[360px]">
              {docModal.loading ? (
                <div className="text-xs text-slate-400 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                  กำลังสร้าง Presigned URL ที่ปลอดภัยจาก AWS S3 Private Bucket...
                </div>
              ) : docModal.error || !docModal.resolvedUrl ? (
                <div className="text-center space-y-2 max-w-md">
                  <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
                  <div className="text-sm font-bold text-white">ไม่สามารถแสดงภาพเอกสารได้</div>
                  <div className="text-xs text-slate-400">{docModal.error || 'ไม่พบไฟล์เอกสารต้นทาง'}</div>
                  <div className="text-[10px] font-mono text-slate-600 break-all">{docModal.rawKey}</div>
                </div>
              ) : isPdf(docModal.resolvedUrl) ? (
                <iframe
                  src={docModal.resolvedUrl}
                  className="w-full h-[320px] sm:h-[480px] rounded-xl border border-white/10 bg-white"
                  title={docModal.title}
                />
              ) : (
                <img
                  src={docModal.resolvedUrl}
                  alt={docModal.title}
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transition: 'transform 0.2s ease',
                  }}
                  className="max-h-[500px] max-w-full rounded-xl object-contain shadow-2xl"
                />
              )}
            </div>

            {/* Viewer Controls */}
            <div className="p-4 border-t border-white/10 bg-slate-900 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-white flex items-center gap-1"
                >
                  <ZoomOut className="w-3.5 h-3.5" /> ย่อ
                </button>
                <span className="text-xs font-mono text-slate-400 w-12 text-center">{Math.round(zoom * 100)}%</span>
                <button
                  onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-white flex items-center gap-1"
                >
                  <ZoomIn className="w-3.5 h-3.5" /> ขยาย
                </button>
                <button
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-white flex items-center gap-1"
                >
                  <RotateCw className="w-3.5 h-3.5" /> หมุน 90°
                </button>
                {docModal.resolvedUrl && (
                  <a
                    href={docModal.resolvedUrl}
                    target="_blank"
                    rel="noopener" // the API needs the referrer to pick the staff session
                    className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-sky-400 flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> แท็บใหม่
                  </a>
                )}
              </div>

              <div className="flex items-center gap-2">
                {docModal.driverId && docModal.docType && (
                  <button
                    onClick={() => handleRequestReupload(docModal.driverId!, docModal.docType!)}
                    className="px-4 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 font-bold text-xs"
                  >
                    ขอให้อัปโหลดเอกสารนี้ใหม่
                  </button>
                )}
                <button
                  onClick={() => setDocModal(null)}
                  className="px-5 py-2 rounded-xl bg-emerald-500 text-slate-950 font-black text-xs"
                >
                  ปิดหน้าต่าง
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
