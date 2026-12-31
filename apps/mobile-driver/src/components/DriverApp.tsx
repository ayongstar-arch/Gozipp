import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAuthStore } from '../stores/authStore';
import { useRideStore } from '../stores/rideStore';
import { Driver, Rider, Location } from '../types';
import { APP_LOGO_PATH, APP_LOGO_DARK_PATH, MAP_CENTER, STATION_ZONES, FAIRNESS_WEIGHTS, API_BASE_URL } from '../constants';
import { socket } from '../services/socket';
import { useFirebasePhoneAuth } from '../hooks/useFirebasePhoneAuth';
import { watchPosition, clearWatch, type EnhancedLocation } from '../services/geolocation';
import { calculateFairnessScore } from '../services/scheduler';
import InstallPwaPrompt from './InstallPwaPrompt';
import dynamic from 'next/dynamic';
import ChatModal from './ChatModal';
import SOSButton from './SOSButton';
import { driverSoundManager } from '../services/sound.service';
import { SoundSettingsModal } from './SoundSettingsModal';
import { otpExtras, rememberOtpRequest, otpRequestIdFor, getConsent, listenForSmsOtp, resolveOtpProvider } from '@/lib/otpClient';
import ConsentCheckboxes from '@/components/ConsentCheckboxes';
import VehicleManager from './VehicleManager';
import TripSummaryModal, { CompletedTrip } from './TripSummaryModal';
import { useDriverWellbeing } from '../hooks/useDriverWellbeing';
import FeedbackHost, { askConfirm, notify } from './driver/feedback';
import PinInput, { PIN_LENGTH } from './driver/PinInput';
import AccountSheet from './driver/AccountSheet';
import InviteSheet from './driver/InviteSheet';
import RewardsSheet from './driver/RewardsSheet';
import SwitchGate from './driver/SwitchGate';
import { finishLink, takeSwitchCode } from '@/lib/roleSwitch';
import { calculateEstimatedDistanceKm } from '@/lib/geo';
import { SESSION_EXPIRED } from '@/lib/session';
import { isWeakPin, WEAK_PIN_MESSAGE } from '@/lib/pinPolicy';
import { OfflineHome, OnlineHome } from './driver/DriverHome';
import { ActiveTrip, JobOffer, type TripPhase, type PassengerLive } from './driver/JobScreens';

const DemandHeatmapView = dynamic(() => import('./DemandHeatmapView'), { ssr: false });

interface DriverAppProps {
    driverData: Driver | undefined;
    matchedRider: Rider | undefined;
}

type OtpPurpose = 'REGISTER' | 'RESET_PIN' | 'VERIFY_DEVICE';
type AuthStep = 'ONBOARDING' | 'LOGIN' | 'LOGIN_PIN' | 'OTP' | 'REGISTER' | 'PENDING' | 'SETUP_PIN' | 'DASHBOARD';

// Real dispatch payload from backend RIDE_OFFER { trip, expiresInSeconds }.
// getTripForDispatch(): { id, passengerId, passengerName, status, pickup{lat,lng,address}, destination{lat,lng,address}, fare, distanceKm, requestedAt }
interface DriverJob {
    tripId: string;
    offerId?: string;
    serviceType?: string;
    passengerId: string;
    passengerName: string;
    pickup: { lat: number; lng: number; address: string; note?: string };
    destination: { lat: number; lng: number; address: string };
    distanceKm: number;
    fare: number;
    message?: string;
    /** Given when the driver arrives; the passenger says it before getting on. */
    boardingCode?: string;
}

/** Accepted a job and not finished it yet. */
const isWorking = (status?: string): boolean => status === 'MATCHED' || status === 'EN_ROUTE';

/** How often a moving driver's position goes to the server; a change of status is sent at once. */
const GPS_SEND_MS = 4000;

const formatDist = (km: number): string =>
    km < 1 ? `${Math.round(km * 1000)} เมตร` : `${km.toFixed(1)} กม.`;

const DriverScreens: React.FC<DriverAppProps> = ({ driverData: initialDriverData, matchedRider: initialMatchedRider }) => {
    const [driverData, setDriverData] = useState<Driver | undefined>(initialDriverData);
    const [acceptTerms, setAcceptTerms] = useState(false);
    const [matchedRider, setMatchedRider] = useState<Rider | undefined>(initialMatchedRider);
    const [authStep, setAuthStep] = useState<AuthStep>('ONBOARDING');
    const [pinCode, setPinCode] = useState('');
    const [showPerformance, setShowPerformance] = useState(false); // New: Performance View

    const [phoneNumber, setPhoneNumber] = useState('');

    // Registration State
    const [regForm, setRegForm] = useState({
        name: '',
        nickname: '',
        vestNumber: '',
        plate: '',
        inviteCode: '',
        winId: '',
        winName: '',
        profilePic: null as string | null,
        lineId: '',
        zones: [] as string[],
        shifts: [] as string[],
        serviceTypes: [] as string[],
        trainingCompleted: [] as string[]
    });
    const [regStep, setRegStep] = useState(1); // New: Registration Step (1: Identity, 2: Vehicle, 3: Verify)
    const [stationSearch, setStationSearch] = useState('');
    const [showStationList, setShowStationList] = useState(false);

    // OTP & Auth State
    const [otpCode, setOtpCode] = useState(['', '', '', '', '', '']);
    const [authError, setAuthError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [otpCountdown, setOtpCountdown] = useState(0);
    const [otpPurpose, setOtpPurpose] = useState<OtpPurpose>('REGISTER');
    const [otpByFirebase, setOtpByFirebase] = useState(false);
    // Proof that the PIN was right on a new device; sent back with the OTP.
    const deviceTicket = useRef<string | null>(null);
    // New PIN typed once and waiting for the second entry (set-up and reset).
    const [firstPin, setFirstPin] = useState('');
    const [resumeSession, setResumeSession] = useState(false);
    const [isAccountOpen, setIsAccountOpen] = useState(false);
    const [registrationToken, setRegistrationToken] = useState('');

    // Active job (real dispatch data) + trip phase for navigation
    const [activeJob, setActiveJob] = useState<DriverJob | null>(null);
    const [tripPhase, setTripPhase] = useState<TripPhase>('TO_PICKUP');
    const [offRouteAlert, setOffRouteAlert] = useState<{ active: boolean; distanceM: number; at?: string } | null>(null);

    // Admin ticket recovery (lost phone/SIM)
    const [recoveryTicket, setRecoveryTicket] = useState('');
    const [showRecovery, setShowRecovery] = useState(false);

    const [hasNewJob, setHasNewJob] = useState(false);
    const [offerExpiresAt, setOfferExpiresAt] = useState<number>();

    // Sound & Notification Settings Modal
    const [isSoundModalOpen, setIsSoundModalOpen] = useState(false);
    const [isVehicleManagerOpen, setIsVehicleManagerOpen] = useState(false);
    const [completedTrip, setCompletedTrip] = useState<CompletedTrip | null>(null);

    // Score Info Modal
    const [showScoreInfo, setShowScoreInfo] = useState(false);
    const [showDemandHeatmap, setShowDemandHeatmap] = useState(false);

    // Real Queue Status State
    const [queueData, setQueueData] = useState<{
        status: string;
        winId: string | null;
        winName: string;
        position: number | null;
        totalDrivers: number;
        score: number;
    }>({
        status: 'ROAMING',
        winId: null,
        winName: 'กำลังเชื่อมต่อคิว...',
        position: null,
        totalDrivers: 1,
        score: 0,
    });

    // Real Driver Trips History State
    const [driverTrips, setDriverTrips] = useState<any[]>([]);
    const [isLoadingTrips, setIsLoadingTrips] = useState(false);

    // Pricing R1.0 GP% policy awareness per service type (no fare/money numbers shown on driver screen)
    const [pricingCommissionByService, setPricingCommissionByService] = useState<{ MOTO: number; TAXI: number }>({
        MOTO: 0,
        TAXI: 0,
    });
    useEffect(() => {
        fetch(`${API_BASE_URL}/api/v1/passenger/pricing-config`)
            .then((res) => (res.ok ? res.json() : null))
            .then((cfg) => {
                if (!cfg?.services) return;
                setPricingCommissionByService({
                    MOTO: Number(cfg.services?.MOTO?.driverCommissionPct ?? 0),
                    TAXI: Number(cfg.services?.TAXI?.driverCommissionPct ?? 0),
                });
            })
            .catch(() => {});
    }, []);

    // Handed over from the passenger app, on a fresh page or one that is already open.
    const [switchCode, setSwitchCode] = useState<string | null>(null);
    useEffect(() => {
        const check = () => {
            const code = takeSwitchCode();
            if (code) setSwitchCode(code);
        };
        check();
        window.addEventListener('hashchange', check);
        return () => window.removeEventListener('hashchange', check);
    }, []);
    useEffect(() => {
        if (authStep === 'DASHBOARD') finishLink();
    }, [authStep]);

    // Auto-detect returning driver with saved phone and PIN
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const savedPhone = localStorage.getItem('gozipp_saved_phone');
        const hasPin = localStorage.getItem('gozipp_has_pin') === 'true';
        const explicitSwitch = sessionStorage.getItem('gozipp_explicit_switch') === 'true';
        if (savedPhone && !explicitSwitch) {
            setPhoneNumber(savedPhone);
            if (hasPin) {
                setAuthStep('LOGIN_PIN');
            }
        }
    }, []);

    // The session ran out and could not be renewed: ask for the PIN, then carry on where the driver was.
    useEffect(() => {
        const onExpired = () => {
            if (authStep !== 'DASHBOARD') return;
            setPhoneNumber(prev => prev || localStorage.getItem('gozipp_saved_phone') || '');
            setPinCode('');
            setIsAccountOpen(false);
            setResumeSession(true);
            setAuthError('หมดเวลาการเข้าระบบ ใส่ PIN เพื่อทำงานต่อ');
            setAuthStep('LOGIN_PIN');
        };
        window.addEventListener(SESSION_EXPIRED, onExpired);
        return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
    }, [authStep]);

    // QR Share Modal
    const [showQrModal, setShowQrModal] = useState(false);
    const [showRewards, setShowRewards] = useState(false);

    // Chat Modal
    const [showChatModal, setShowChatModal] = useState(false);
    const [currentTripId, setCurrentTripId] = useState<string>('');

    const isOnline = driverData?.status !== undefined;
    const isTaxiDriverProfile = (regForm.serviceTypes || []).includes('TAXI');
    const activeCommissionPct = pricingCommissionByService[isTaxiDriverProfile ? 'TAXI' : 'MOTO'] ?? 0;
    const commissionHeadlineLabel =
        activeCommissionPct === 0
            ? 'ค่า GP 0% รับเงินเต็ม'
            : `ค่าบริการแพลตฟอร์ม GP ${activeCommissionPct}% (รับ ${100 - activeCommissionPct}%)`;
    const offlineCommissionBanner =
        activeCommissionPct === 0
            ? 'รายได้ทั้งหมดเป็นของคุณ (GP 0%)'
            : `นโยบายค่าบริการปัจจุบัน GP ${activeCommissionPct}%`;
    // Keeps the screen awake while online and reminds the driver to rest after long shifts.
    const wellbeing = useDriverWellbeing(isOnline);
    const isBusy = isWorking(driverData?.status);
    // For socket and GPS callbacks, which outlive the render that created them.
    const isBusyRef = useRef(isBusy);
    isBusyRef.current = isBusy;
    const hasOfferRef = useRef(false);
    hasOfferRef.current = hasNewJob;
    const lastGpsRef = useRef<EnhancedLocation | null>(null);
    /** Trip whose acceptance the server has not confirmed yet. */
    const acceptingTripRef = useRef<string | null>(null);
    const [passengerLive, setPassengerLive] = useState<(PassengerLive & { tripId: string }) | null>(null);
    const [pickupUnseen, setPickupUnseen] = useState<{ tripId: string; revision: number } | null>(null);

    // Poll real queue status periodically when online
    useEffect(() => {
        if (!isOnline || authStep !== 'DASHBOARD') return;
        const driverId = driverData?.id || useAuthStore.getState().user?.id || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_driver_id') : null);
        if (!driverId) return;

        const fetchQueue = async () => {
            try {
                const token = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
                const res = await fetch(`${API_BASE_URL}/api/v1/driver/queue-status?driverId=${driverId}`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                });
                if (res.ok) {
                    const data = await res.json();
                    setQueueData({
                        status: data.status || 'ROAMING',
                        winId: data.winId || null,
                        winName: data.winName || regForm.winName || 'วินประจำ',
                        position: data.position ?? null,
                        totalDrivers: data.totalDrivers || 1,
                        score: Number(data.score) || 0,
                    });
                }
            } catch (err) {
                console.warn('Queue status poll error:', err);
            }
        };

        fetchQueue();
        const interval = setInterval(fetchQueue, 5000);
        return () => clearInterval(interval);
    }, [isOnline, authStep, driverData?.id]);

    // Fetch real driver trips when Performance view is opened
    useEffect(() => {
        if (!showPerformance) return;
        const fetchTrips = async () => {
            setIsLoadingTrips(true);
            try {
                const token = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
                if (!token) return;
                const res = await fetch(`${API_BASE_URL}/api/v1/driver/trips?page=1&limit=10`, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    setDriverTrips(data.trips || []);
                }
            } catch (e) {
                console.warn('Failed to load driver trips:', e);
            } finally {
                setIsLoadingTrips(false);
            }
        };
        fetchTrips();
    }, [showPerformance]);

    // --- LOGIC: STATION SEARCH & CREATE ---
    const filteredStations = useMemo(() => {
        if (!stationSearch) return [];
        return STATION_ZONES.filter(s => s.name.includes(stationSearch) || s.id.includes(stationSearch));
    }, [stationSearch]);

    const UI = {
        title: "GOZIPP",
        slogan: "รวดเร็ว ปลอดภัย รายได้มั่นคง"
    };

    const handleSelectStation = (station: { id: string, name: string }) => {
        setRegForm(prev => ({ ...prev, winId: station.id, winName: station.name }));
        setStationSearch(station.name);
        setShowStationList(false);
    };

    const handleCreateStation = () => {
        // Auto-generate ID for new station
        const newId = `WIN-NEW-${Math.floor(Math.random() * 10000)}`;
        const newName = stationSearch; // User typed name
        setRegForm(prev => ({ ...prev, winId: newId, winName: newName }));
        // In a real app, we would emit an event to create this station in the DB immediately
        notify(`สร้างวินใหม่ “${newName}” รหัส ${newId}`);
        setShowStationList(false);
    };

    const handleChat = () => {
        if (matchedRider) {
            setCurrentTripId(activeJob?.tripId || matchedRider.id);
            setShowChatModal(true);
        } else {
            notify('ไม่มีงานที่กำลังทำอยู่');
        }
    };

    // --- OTP Countdown Timer ---
    useEffect(() => {
        if (otpCountdown > 0) {
            const timer = setTimeout(() => setOtpCountdown(c => c - 1), 1000);
            return () => clearTimeout(timer);
        }
    }, [otpCountdown]);

    // --- Firebase OTP (MASTER) ---
    const {
        sendOtp: sendFirebaseOtp,
        verifyOtp: confirmFirebaseOtp,
        initRecaptcha: initFirebaseRecaptcha,
    } = useFirebasePhoneAuth();

    useEffect(() => {
        initFirebaseRecaptcha('driver-send-otp-btn');
    }, [initFirebaseRecaptcha]);

    // --- API FUNCTIONS (Firebase OTP + Backend SMS Fallback) ---
    const requestOtp = async (targetPhone?: string, purpose: OtpPurpose = 'REGISTER') => {
        const phone = (targetPhone || phoneNumber).replace(/\D/g, '');
        if (!/^0[689]\d{8}$/.test(phone)) {
            setAuthError('กรุณากรอกเบอร์โทรศัพท์มือถือไทย 10 หลัก');
            return false;
        }

        setIsLoading(true);
        setAuthError('');

        try {
            let sent = false;
            let byFirebase = false;
            const otpProvider = await resolveOtpProvider();

            if (otpProvider !== 'thaibulksms') {
                try {
                    sent = byFirebase = await sendFirebaseOtp(phone);
                } catch (fbErr: any) {
                    console.warn('Firebase sendOtp error, attempting backend fallback:', fbErr);
                }
            }

            if (!sent) {
                try {
                    const res = await fetch(`${API_BASE_URL}/api/v1/auth/request-otp`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ phoneNumber: phone, purpose, role: 'DRIVER', deviceTicket: deviceTicket.current || undefined, ...(await otpExtras()) })
                    });
                    const data = await res.json().catch(() => ({}));
                    rememberOtpRequest(phone, data);
                    if (res.ok && data.success) {
                        sent = true;
                    } else {
                        throw new Error(data.message || 'ไม่สามารถส่งรหัส OTP ได้ กรุณารอสักครู่แล้วลองใหม่');
                    }
                } catch (fallbackErr: any) {
                    throw new Error(fallbackErr.message || 'ไม่สามารถส่งรหัส OTP ได้');
                }
            }

            setPhoneNumber(phone);
            setOtpPurpose(purpose);
            setOtpByFirebase(byFirebase);
            setPinCode('');
            setFirstPin('');
            setOtpCode(['', '', '', '', '', '']);
            setOtpCountdown(60);
            // Auto-fill the code from the SMS (WebOTP) when supported.
            listenForSmsOtp((code) => setOtpCode(code.split('')));
            setAuthStep('OTP');
            return true;
        } catch (err: any) {
            setAuthError(err.message || 'เกิดข้อผิดพลาดในการส่ง OTP');
            return false;
        } finally {
            setIsLoading(false);
        }
    };

    const handleRegisterAndRequestOtp = async () => {
        const phone = phoneNumber.replace(/\D/g, '');
        if (!/^0[689]\d{8}$/.test(phone)) {
            setAuthError('กรุณากรอกเบอร์โทรศัพท์มือถือไทย 10 หลัก');
            return;
        }
        if (!regForm.name.trim()) {
            setAuthError('กรุณากรอกชื่อ-นามสกุลจริง');
            return;
        }
        if (!regForm.plate.trim()) {
            setAuthError('กรุณากรอกป้ายทะเบียนรถมอเตอร์ไซค์');
            return;
        }

        setIsLoading(true);
        setAuthError('');

        try {
            // Check if driver is already registered with PIN
            try {
                const statusRes = await fetch(`${API_BASE_URL}/api/v1/auth/check-status`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'omit',
                    body: JSON.stringify({ phoneNumber: phone, role: 'DRIVER' })
                });
                const statusData = await statusRes.json().catch(() => ({}));
                if (statusData.exists && statusData.hasPin) {
                    setPhoneNumber(phone);
                    setAuthStep('LOGIN_PIN');
                    setIsLoading(false);
                    return;
                }
            } catch { /* proceed */ }

            await requestOtp(phone);
        } catch (err: any) {
            setAuthError(err.message || 'เกิดข้อผิดพลาด');
        } finally {
            setIsLoading(false);
        }
    };

    const handleLoginPhone = async () => {
        const phone = phoneNumber.replace(/\D/g, '');
        if (!/^0[689]\d{8}$/.test(phone)) {
            setAuthError('กรุณากรอกเบอร์โทรศัพท์มือถือไทย 10 หลัก');
            return;
        }

        setIsLoading(true);
        setAuthError('');

        try {
            const statusRes = await fetch(`${API_BASE_URL}/api/v1/auth/check-status`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'omit',
                body: JSON.stringify({ phoneNumber: phone, role: 'DRIVER' })
            });
            const statusData = await statusRes.json().catch(() => ({}));

            if (statusData.exists && statusData.hasPin) {
                setPhoneNumber(phone);
                setAuthStep('LOGIN_PIN');
                return;
            }

            // Not yet registered or has no PIN -> send OTP
            await requestOtp(phone);
        } catch (err: any) {
            setAuthError(err.message || 'เกิดข้อผิดพลาด');
        } finally {
            setIsLoading(false);
        }
    };

    const handleSwitchAccount = async () => {
        if (!(await askConfirm({
            title: 'ใช้เบอร์อื่นในเครื่องนี้?',
            body: `เครื่องนี้จะไม่จำเบอร์ ${phoneNumber} อีก`,
            confirmLabel: 'เปลี่ยนเบอร์',
        }))) return;
        setResumeSession(false);
        setDriverData(undefined);
        setActiveJob(null);
        setMatchedRider(undefined);
        if (typeof window !== 'undefined') {
            sessionStorage.setItem('gozipp_explicit_switch', 'true');
            localStorage.removeItem('gozipp_saved_phone');
            localStorage.removeItem('gozipp_has_pin');
        }
        setPhoneNumber('');
        setPinCode('');
        setOtpCode(['', '', '', '', '', '']);
        setAuthError('');
        setAuthStep('LOGIN');
    };

    const handleForgotPin = async () => {
        if (!phoneNumber) {
            setAuthStep('LOGIN');
            return;
        }
        await requestOtp(phoneNumber, 'RESET_PIN');
    };

    const handleLogout = async () => {
        if (!(await askConfirm({ title: 'ออกจากระบบ?', body: 'ครั้งต่อไปเข้าได้ด้วย PIN เดิม', confirmLabel: 'ออกจากระบบ' }))) return;
        setPhoneNumber(prev => prev || localStorage.getItem('gozipp_saved_phone') || '');
        useAuthStore.getState().logout();
        setIsAccountOpen(false);
        setDriverData(undefined);
        setPinCode('');
        setAuthError('');
        setAuthStep('LOGIN_PIN');
    };

    /** Shared ending of every sign-in to an existing account: PIN, PIN + OTP, and PIN reset. */
    const openDashboard = (data: any) => {
        const { user, accessToken, refreshToken } = data;
        if (accessToken) {
            localStorage.setItem('gozipp_access_token', accessToken);
            useAuthStore.getState().setToken(accessToken, refreshToken || null);
        }
        if (user?.id) {
            localStorage.setItem('gozipp_driver_id', user.id);
            localStorage.setItem('gozipp_saved_phone', user.phone || phoneNumber);
            localStorage.setItem('gozipp_has_pin', 'true');
            sessionStorage.removeItem('gozipp_explicit_switch');
            useAuthStore.getState().setUser(user);
            // After an expired session the job and queue state on screen are still the right ones.
            if (!resumeSession) {
                setDriverData(prev => ({
                    ...(prev || {}),
                    id: user.id,
                    name: user.name,
                    phone: user.phone,
                    plate: user.licensePlate || 'TBD',
                    rating: 5.0,
                    totalTrips: 0,
                    status: 'IDLE'
                } as any));
            }
        }
        deviceTicket.current = null;
        setPinCode('');
        setFirstPin('');
        setAuthError('');
        setAuthStep('DASHBOARD');
        // Reopened mid-job: the job was sent while the PIN screen was still loading, so ask for it again.
        socket.resync();
    };

    const verifyExistingAccount = async () => {
        const otp = otpCode.join('');
        if (otp.length < 6) return;
        if (otpPurpose === 'RESET_PIN') {
            if (isWeakPin(pinCode)) return setAuthError(WEAK_PIN_MESSAGE);
            if (pinCode !== firstPin) return setAuthError('PIN ใหม่สองครั้งไม่ตรงกัน');
        }
        setIsLoading(true);
        setAuthError('');
        try {
            const idToken = otpByFirebase ? await confirmFirebaseOtp(otp) : null;
            if (otpByFirebase && !idToken) throw new Error('รหัส OTP ไม่ถูกต้องหรือหมดอายุ');
            const res = await fetch(`${API_BASE_URL}/api/v1/auth/verify-otp`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'omit',
                body: JSON.stringify({
                    phoneNumber,
                    purpose: otpPurpose,
                    role: 'DRIVER',
                    ...(idToken ? { idToken } : { otp, otpRequestId: otpRequestIdFor(phoneNumber) }),
                    ...(otpPurpose === 'RESET_PIN' ? { newPin: pinCode } : { deviceTicket: deviceTicket.current }),
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                // The 15-minute ticket ran out: only the PIN step can issue a new one.
                if (data.code === 'DEVICE_TICKET_EXPIRED') setAuthStep('LOGIN_PIN');
                throw new Error(data.message || 'ยืนยัน OTP ไม่สำเร็จ');
            }
            openDashboard(data);
            notify(otpPurpose === 'RESET_PIN' ? 'ตั้ง PIN ใหม่แล้ว' : 'ยืนยันเครื่องนี้แล้ว ครั้งต่อไปใช้แค่ PIN');
        } catch (err: any) {
            setAuthError(err.message || 'ยืนยัน OTP ไม่สำเร็จ');
        } finally {
            setIsLoading(false);
        }
    };

    const verifyAndLogin = async () => {
        if (otpPurpose !== 'REGISTER') return verifyExistingAccount();
        const otp = otpCode.join('');
        if (otp.length < 6) {
            setAuthError('กรุณากรอกรหัส OTP ให้ครบ 6 หลัก');
            return;
        }

        setIsLoading(true);
        setAuthError('');

        try {
            let idToken: string | null = null;
            const otpProvider = await resolveOtpProvider();

            if (otpProvider !== 'thaibulksms') {
                try {
                    idToken = await confirmFirebaseOtp(otp);
                } catch (fbErr: any) {
                    console.warn('Firebase confirmOtp error, attempting backend fallback:', fbErr);
                }
            }

            let data: any = null;
            if (idToken) {
                const res = await fetch(`${API_BASE_URL}/api/v1/auth/firebase-verify`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'omit',
                    body: JSON.stringify({
                        idToken,
                        phoneNumber,
                        ...getConsent(),
                        name: regForm.name.trim() || undefined,
                        role: 'DRIVER',
                        purpose: 'REGISTER',
                        referralCode: regForm.inviteCode || undefined
                    })
                });
                data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.message || 'ยืนยัน OTP ไม่สำเร็จ');
            } else {
                // Backend fallback verify
                const res = await fetch(`${API_BASE_URL}/api/v1/auth/verify-otp`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'omit',
                    body: JSON.stringify({
                        phoneNumber,
                        otp,
                        otpRequestId: otpRequestIdFor(phoneNumber),
                        purpose: 'REGISTER',
                        role: 'DRIVER',
                        name: regForm.name.trim() || 'พาร์ทเนอร์คนขับ',
                        referralCode: regForm.inviteCode || undefined
                    })
                });
                data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.message || 'รหัส OTP ไม่ถูกต้องหรือหมดอายุ');
            }

            // Register/save driver vehicle details if filled
            if (regForm.name && regForm.plate) {
                try {
                    await fetch(`${API_BASE_URL}/api/v1/auth/driver-register`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(data.accessToken ? { Authorization: `Bearer ${data.accessToken}` } : {})
                        },
                        body: JSON.stringify({
                            phoneNumber,
                            fullName: regForm.name,
                            licensePlate: regForm.plate,
                            nickname: regForm.nickname,
                            vestNumber: regForm.vestNumber,
                            winId: regForm.winId || '',
                            winName: regForm.winName || '',
                            inviteCode: regForm.inviteCode || 'WIN888',
                            profilePicUrl: regForm.profilePic
                        })
                    });
                } catch { /* noop */ }
            }

            const driverId = data.driverId || data.user?.id || '';
            if (driverId && typeof window !== 'undefined') {
                localStorage.setItem('gozipp_driver_id', driverId);
            }
            if (data.accessToken && typeof window !== 'undefined') {
                localStorage.setItem('gozipp_access_token', data.accessToken);
                useAuthStore.getState().setToken(data.accessToken, data.refreshToken || null);
            }
            if (phoneNumber && typeof window !== 'undefined') {
                localStorage.setItem('gozipp_saved_phone', phoneNumber);
            }
            if (data.user) {
                useAuthStore.getState().setUser(data.user);
            }
            setRegistrationToken(driverId);

            // Flow: If driver already has PIN -> DASHBOARD
            // If driver doesn't have PIN -> SETUP_PIN !
            if (data.hasPin) {
                if (typeof window !== 'undefined') {
                    localStorage.setItem('gozipp_has_pin', 'true');
                }
                setAuthStep('DASHBOARD');
            } else {
                setPinCode('');
                setAuthStep('SETUP_PIN');
            }
        } catch (err: any) {
            setAuthError(err.message || 'เกิดข้อผิดพลาดในการยืนยัน OTP');
        } finally {
            setIsLoading(false);
        }
    };

    const handleFileUpload = async (file: File, type: string) => {
        setIsLoading(true);
        try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('type', type);
            formData.append('driverId', useAuthStore.getState().user?.id || 'temp');

            const uploadToken = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
            const res = await fetch(`${API_BASE_URL}/api/v1/upload/onboarding`, {
                method: 'POST',
                credentials: 'omit',
                headers: uploadToken ? { Authorization: `Bearer ${uploadToken}` } : undefined,
                body: formData
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'อัปโหลดไม่สำเร็จ');
            
            // If it's a profile pic, update regForm
            if (type === 'PROFILE') {
                setRegForm(prev => ({ ...prev, profilePic: data.url }));
            }
            
            return data.url;
        } catch (err: any) {
            setAuthError(err.message);
        } finally {
            setIsLoading(false);
        }
    };

    const handleRegister = async () => {
        if (!regForm.name || !phoneNumber) {
            setAuthError('กรุณากรอกชื่อจริงและเบอร์โทร');
            return;
        }

        setIsLoading(true);
        setAuthError('');

        try {
            // 1. Register Initial Record
            const regToken = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
            const res = await fetch(`${API_BASE_URL}/api/v1/auth/driver-register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(regToken ? { Authorization: `Bearer ${regToken}` } : {}) },
                credentials: 'omit',
                body: JSON.stringify({
                    phoneNumber,
                    fullName: regForm.name,
                    licensePlate: regForm.plate || 'TBD',
                    nickname: regForm.nickname,
                    vestNumber: regForm.vestNumber,
                    winId: regForm.winId || '',
                    winName: regForm.winName || '',
                    inviteCode: regForm.inviteCode || 'WIN888',
                    profilePicUrl: regForm.profilePic,
                    registrationToken
                })
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'ลงทะเบียนไม่สำเร็จ');
            
            // Move to Step 2
            setRegStep(2);
        } catch (err: any) {
            setAuthError(err.message || 'เกิดข้อผิดพลาด');
        } finally {
            setIsLoading(false);
        }
    };

    const submitOnboardingData = async () => {
        setIsLoading(true);
        try {
            const driverId = useAuthStore.getState().user?.id;
            const submitToken = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
            // Call the aggregate submit endpoint (authenticated; server derives driverId from the token)
            await fetch(`${API_BASE_URL}/api/v1/driver/onboarding/submit`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(submitToken ? { Authorization: `Bearer ${submitToken}` } : {}) },
                body: JSON.stringify({ driverId })
            });
            setRegStep(6);
        } catch (err) {
            console.error('Submit failed', err);
        } finally {
            setIsLoading(false);
        }
    };

    const handleOtpChange = (index: number, value: string) => {
        if (isNaN(Number(value))) return;
        const newOtp = [...otpCode];
        newOtp[index] = value.substring(value.length - 1);
        setOtpCode(newOtp);
        setAuthError('');

        if (value && index < 5) {
            const nextInput = document.getElementById(`driver-otp-${index + 1}`);
            nextInput?.focus();
        }
    };

    const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Backspace') {
            if (!otpCode[index] && index > 0) {
                const newOtp = [...otpCode];
                newOtp[index - 1] = '';
                setOtpCode(newOtp);
                document.getElementById(`driver-otp-${index - 1}`)?.focus();
            }
        }
    };

    const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
        e.preventDefault();
        const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
        if (!pasted) return;
        const newOtp = [...otpCode];
        for (let i = 0; i < 6; i++) {
            newOtp[i] = pasted[i] || '';
        }
        setOtpCode(newOtp);
        setAuthError('');
        const nextIdx = Math.min(pasted.length, 5);
        document.getElementById(`driver-otp-${nextIdx}`)?.focus();
    };

    // --- LINE NOTIFY & BACKGROUND ALERT LOGIC ---
    const triggerBackgroundAlert = (title: string, body: string) => {
        // 1. Play Sound
        const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
        audio.play().catch(e => console.error("Audio play failed", e));

        // 2. Show System Notification (Works when tab is inactive/minimized)
        if ('Notification' in window && Notification.permission === 'granted') {
            // Check if document is hidden (user is on another app)
            if (document.hidden) {
                const n = new Notification(title, {
                    body: body,
                    icon: APP_LOGO_PATH,
                    tag: 'job-alert'
                });
                n.onclick = () => {
                    window.focus();
                    n.close();
                };
            }
        }
    };

    // --- AUTO-FILL DEEP LINKING ---
    useEffect(() => {
        const getInviteCode = () => {
            const urlParams = new URLSearchParams(window.location.search);
            let code = urlParams.get('invite');
            if (!code && window.location.hash.includes('?')) {
                const hashParams = new URLSearchParams(window.location.hash.split('?')[1]);
                code = hashParams.get('invite');
            }
            return code;
        };

        const inviteCode = getInviteCode();
        if (inviteCode) {
            // If invite code is a Station ID, pre-fill it
            const station = STATION_ZONES.find(s => s.id === inviteCode);
            if (station) {
                handleSelectStation(station);
            } else {
                // Assume it's a raw ID
                setRegForm(prev => ({ ...prev, winId: inviteCode, winName: 'Unknown Station' }));
            }
        }
    }, []);
    // Sync initial props
    useEffect(() => {
        if (initialDriverData) setDriverData(initialDriverData);
    }, [initialDriverData]);

    useEffect(() => {
        if (initialMatchedRider) setMatchedRider(initialMatchedRider);
    }, [initialMatchedRider]);

    // Load active driver profile from database on mount if user exists
    useEffect(() => {
        const currentUser = useAuthStore.getState().user;
        const driverId = currentUser?.id || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_driver_id') : null);
        if (authStep === 'DASHBOARD' && resumeSession) {
            setResumeSession(false);
            return;
        }
        if (authStep === 'DASHBOARD' && driverId) {
            const loadDriverProfile = async () => {
                let profile: any = null;
                const token = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
                
                try {
                    if (token) {
                        const res = await fetch(`${API_BASE_URL}/api/v1/driver/profile`, {
                            headers: { Authorization: `Bearer ${token}` }
                        });
                        if (res.ok) profile = await res.json();
                    }
                    if (!profile && driverId) {
                        const statusToken = useAuthStore.getState().token || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null);
                        const res = await fetch(`${API_BASE_URL}/api/v1/driver/onboarding/status`, {
                            headers: statusToken ? { Authorization: `Bearer ${statusToken}` } : {}
                        });
                        if (res.ok) profile = await res.json();
                    }
                } catch (apiErr) {
                    console.warn('API driver profile fetch error:', apiErr);
                }

                if (profile) {
                    setDriverData(prev => ({
                        ...(prev || {}),
                        id: profile.id,
                        name: profile.name || prev?.name || 'พาร์ทเนอร์คนขับ',
                        plate: profile.plate || prev?.plate || '',
                        photoUrl: profile.profile_pic_url || profile.profilePicUrl,
                        // A job restored by the live connection wins over this slower reply.
                        status: isWorking(prev?.status) ? prev!.status
                            : ['IDLE', 'BUSY'].includes(profile.current_status || profile.currentStatus) ? 'IDLE' : undefined,
                        location: MAP_CENTER,
                        earnings: Number(profile.total_earnings || profile.totalEarnings || 0),
                        totalTrips: Number(profile.total_trips || profile.totalTrips || 0),
                        rating: Number(profile.rating || 5),
                        lastTripTime: Date.now(),
                        joinedQueueTime: Date.now(),
                    }));
                    
                    const stationId = profile.station_id || profile.stationId;
                    if (stationId) {
                        useRideStore.getState().setStationId(stationId);
                    }
                    const stationName = profile.stationName || profile.winName;
                    if (stationName) {
                        setRegForm(prev => ({ ...prev, winName: stationName }));
                    }
                }
            };
            loadDriverProfile();
        }
    }, [authStep]);

    // Subscribe to socket events for matching and status synchronization
    useEffect(() => {
        // Real backend payload: { trip: { id, passengerId, passengerName, pickup{}, destination{}, fare, distanceKm }, expiresInSeconds }
        const handleRideOffer = (data: any) => {
            const trip = data?.trip;
            if (trip?.id && trip?.pickup) {
                const job: DriverJob = {
                    tripId: trip.id,
                    passengerId: trip.passengerId || '',
                    passengerName: trip.passengerName || 'ผู้โดยสาร',
                    pickup: {
                        lat: Number(trip.pickup.lat),
                        lng: Number(trip.pickup.lng),
                        address: trip.pickup.address || 'จุดรับ (ดูหมุดบนแผนที่)', note: trip.pickup.note || undefined,
                    },
                    destination: {
                        lat: Number(trip.destination?.lat),
                        lng: Number(trip.destination?.lng),
                        address: trip.destination?.address || 'จุดหมาย (ดูหมุดบนแผนที่)',
                    },
                    distanceKm: Number(trip.distanceKm) || 0,
                    fare: Number(trip.fare) || 0,
                    message: trip.message,
                };
                setActiveJob(job);
                // Keep legacy matchedRider in sync so map/chat keep working with real coords
                setMatchedRider({
                    id: job.tripId,
                    location: { lat: job.pickup.lat, lng: job.pickup.lng },
                    destination: { lat: job.destination.lat, lng: job.destination.lng },
                    requestTime: Date.now(),
                    waitTime: 0,
                    status: 'MATCHED',
                    priorityScore: 0,
                    message: job.message,
                } as Rider);
                setCurrentTripId(job.tripId);
            } else if (data?.rider) {
                // Legacy fallback payload shape
                setMatchedRider(data.rider);
                setCurrentTripId(data.tripId);
                setActiveJob(null);
            }
            setTripPhase('TO_PICKUP');
            setOfferExpiresAt(data?.expiresInSeconds ? Date.now() + Number(data.expiresInSeconds) * 1000 : undefined);
            setHasNewJob(true);

            // Enterprise-grade audio dispatch alert (Radar Chime / Siren / Voice Loop)
            driverSoundManager.startDispatchAlert({
                serviceType: 'MOTO',
                fare: Number(activeJob?.fare || 0),
                distanceKm: Number(activeJob?.distanceKm || 0),
            });
        };

        // Dual Mobility: TAXI Ride Offer (Stage 4)
        const handleTaxiRideOffer = (data: any) => {
            console.log('[Socket] TAXI_RIDE_OFFER received:', data);
            const trip = data?.trip;
            const offer = data?.offer;
            if (trip?.id && trip?.pickup) {
                const job: DriverJob = {
                    tripId: trip.id,
                    offerId: offer?.offerId,
                    serviceType: 'TAXI',
                    passengerId: trip.passengerId || '',
                    passengerName: trip.passengerName || 'ผู้โดยสาร (GOZIPP TAXI)',
                    pickup: {
                        lat: Number(trip.pickup.lat),
                        lng: Number(trip.pickup.lng),
                        address: trip.pickup.address || 'จุดรับผู้โดยสาร TAXI', note: trip.pickup.note || undefined,
                    },
                    destination: {
                        lat: Number(trip.destination?.lat),
                        lng: Number(trip.destination?.lng),
                        address: trip.destination?.address || 'จุดหมายปลายทาง',
                    },
                    distanceKm: Number(trip.distanceKm) || 0,
                    fare: Number(trip.fare) || 0,
                    message: `GOZIPP TAXI (${trip.vehicleCategory || 'PUBLIC_TAXI'})`,
                };
                setActiveJob(job);
                setMatchedRider({
                    id: job.tripId,
                    location: { lat: job.pickup.lat, lng: job.pickup.lng },
                    destination: { lat: job.destination.lat, lng: job.destination.lng },
                    requestTime: Date.now(),
                    waitTime: 0,
                    status: 'MATCHED',
                    priorityScore: 0,
                    message: job.message,
                } as Rider);
                setCurrentTripId(job.tripId);
                setTripPhase('TO_PICKUP');
                setOfferExpiresAt(data?.expiresInSeconds ? Date.now() + Number(data.expiresInSeconds) * 1000 : undefined);
                setHasNewJob(true);
                // Enterprise-grade audio dispatch alert for TAXI
                driverSoundManager.startDispatchAlert({
                    serviceType: 'TAXI',
                    fare: Number(job.fare || 0),
                    distanceKm: Number(job.distanceKm || 0),
                });
            }
        };

        const handleRideCancel = () => {
            driverSoundManager.stopDispatchAlert();
            setMatchedRider(undefined);
            setActiveJob(null);
            setHasNewJob(false);
            setDriverData(prev => prev ? { ...prev, status: 'IDLE' } : undefined);
            notify('ผู้โดยสารยกเลิกงานนี้แล้ว', 'error');
        };

        const handleTripComplete = () => {
            driverSoundManager.stopDispatchAlert();
            setMatchedRider(undefined);
            setActiveJob(null);
            setHasNewJob(false);
            setDriverData(prev => prev ? { ...prev, status: 'IDLE' } : undefined);
        };

        const clearJob = () => {
            driverSoundManager.stopDispatchAlert();
            acceptingTripRef.current = null;
            setOffRouteAlert(null);
            setMatchedRider(undefined);
            setActiveJob(null);
            setHasNewJob(false);
            setDriverData(prev => prev && isWorking(prev.status) ? { ...prev, status: 'IDLE' } : prev);
        };

        const handleTripError = (data: { message?: string }) => {
            // The job went to someone else or expired: do not leave the driver on a job they do not have.
            if (acceptingTripRef.current) clearJob();
            notify(data?.message || 'เกิดข้อผิดพลาดจากเซิร์ฟเวอร์', 'error');
        };

        const handleStateRestored = (data: any) => {
            if (data?.type === 'ACTIVE_TRIP' && data.trip) {
                const trip = data.trip;
                const job: DriverJob = {
                    tripId: trip.id || trip.tripId,
                    serviceType: trip.serviceType,
                    passengerId: trip.passengerId || trip.passenger_id || '',
                    passengerName: trip.passengerName || 'ผู้โดยสาร',
                    pickup: {
                        lat: Number(trip.pickup?.lat || trip.pickup_lat),
                        lng: Number(trip.pickup?.lng || trip.pickup_lng),
                        address: trip.pickup?.address || trip.pickup_address || 'จุดรับ (ดูหมุดบนแผนที่)',
                        note: trip.pickup?.note || undefined,
                    },
                    destination: {
                        lat: Number(trip.destination?.lat || trip.dest_lat),
                        lng: Number(trip.destination?.lng || trip.dest_lng),
                        address: trip.destination?.address || trip.dest_address || 'จุดหมาย (ดูหมุดบนแผนที่)',
                    },
                    distanceKm: Number(trip.distanceKm || trip.distance_km) || 0,
                    fare: Number(trip.fare) || 0,
                    message: trip.message,
                    boardingCode: trip.boardingCode || undefined,
                };
                setActiveJob(job);
                setPickupUnseen(trip.pickupUnseen && trip.status === 'ACCEPTED' ? { tripId: job.tripId, revision: trip.pickupRevision } : null);
                setMatchedRider({
                    id: job.tripId,
                    location: { lat: job.pickup.lat, lng: job.pickup.lng },
                    destination: { lat: job.destination.lat, lng: job.destination.lng },
                    requestTime: Date.now(),
                    waitTime: 0,
                    status: 'MATCHED',
                    priorityScore: 0,
                    message: job.message,
                } as Rider);
                setCurrentTripId(job.tripId);
                setHasNewJob(false);
                setTripPhase(trip.status === 'IN_PROGRESS' ? 'TO_DEST' : trip.status === 'DRIVER_ARRIVED' ? 'AT_PICKUP' : 'TO_PICKUP');
                setDriverData(prev => ({
                    ...(prev || {
                        location: MAP_CENTER,
                        earnings: 0,
                        totalTrips: 0,
                        rating: 5,
                        lastTripTime: Date.now(),
                        joinedQueueTime: Date.now(),
                    }),
                    id: prev?.id || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_driver_id') || 'driver' : 'driver'),
                    status: 'MATCHED',
                } as Driver));
            }
        };

        // The server's answer after every (re)connection: a job that ended while there was no signal is closed here.
        const handleSessionReady = (data: { activeTripId?: string | null }) => {
            if (data?.activeTripId || acceptingTripRef.current || !isBusyRef.current) return;
            clearJob();
            notify('งานนี้จบหรือถูกยกเลิกแล้ว');
        };

        // The control centre gave this driver a job; the job itself arrives as STATE_RESTORED.
        const handleAssigned = () => {
            driverSoundManager.stopDispatchAlert();
            driverSoundManager.playVoicePrompt('ศูนย์ควบคุมมอบหมายงานใหม่ให้คุณ');
            notify('ศูนย์ควบคุมมอบหมายงานใหม่ให้คุณ');
        };

        // The passenger moved the pickup. Google Maps still guides to the old point until the driver taps again.
        const handlePickupChanged = (data: any) => {
            if (!data?.tripId || !data.pickup) return;
            const point = { lat: Number(data.pickup.lat), lng: Number(data.pickup.lng) };
            setActiveJob(prev => prev?.tripId === data.tripId
                ? { ...prev, pickup: { ...point, address: data.pickup.address || 'จุดรับใหม่ (ดูหมุดบนแผนที่)', note: data.pickup.note || undefined } }
                : prev);
            setPickupUnseen(prev => prev?.tripId === data.tripId && prev!.revision >= data.revision ? prev : { tripId: data.tripId, revision: data.revision });
            if (window.navigator.vibrate) window.navigator.vibrate([300, 150, 300]);
            driverSoundManager.playVoicePrompt('ผู้โดยสารเปลี่ยนจุดรับ กรุณาดูจุดรับใหม่');
        };
        const handlePassengerLive = (data: any) => {
            if (data?.tripId) setPassengerLive({ tripId: data.tripId, state: data.state, fromPickupM: data.fromPickupM, accuracyM: data.accuracyM, at: Date.now() });
        };
        const handlePassengerLiveEnded = () => setPassengerLive(null);

        const handleOnlineDenied = (data: { message?: string }) => {
            setDriverData(prev => prev ? { ...prev, status: undefined } as unknown as Driver : undefined);
            notify(data?.message || 'ยังเปิดรับงานไม่ได้', 'error');
        };

        const handleTripStatusUpdate = (data: any) => {
            acceptingTripRef.current = null;
            if (data?.status === 'DRIVER_ARRIVED') {
                setTripPhase('AT_PICKUP');
                if (data.boardingCode) {
                    setActiveJob(prev => prev?.tripId === data.tripId ? { ...prev, boardingCode: data.boardingCode } : prev);
                }
            } else if (data?.status === 'IN_PROGRESS') {
                setTripPhase('TO_DEST');
            } else if (data?.status === 'COMPLETED' || data?.status === 'CANCELLED') {
                setOffRouteAlert(null);
                setMatchedRider(undefined);
                setActiveJob(null);
                setHasNewJob(false);
                setDriverData(prev => prev ? { ...prev, status: 'IDLE' } : undefined);
            }
        };

        const handleOffRoute = (data: any) => {
            if (data?.type === 'OFF_ROUTE') {
                setOffRouteAlert({
                    active: true,
                    distanceM: Number(data.distanceM) || 0,
                    at: data.at,
                });
            } else if (data?.type === 'BACK_ON_ROUTE') {
                setOffRouteAlert(null);
            }
        };

        socket.on('TRIP_PICKUP_CHANGED', handlePickupChanged);
        socket.on('PASSENGER_LIVE', handlePassengerLive);
        socket.on('PASSENGER_LIVE_ENDED', handlePassengerLiveEnded);
        socket.on('SESSION_READY', handleSessionReady);
        socket.on('ADMIN_MANUAL_ASSIGNMENT', handleAssigned);
        socket.on('DRIVER_ONLINE_DENIED', handleOnlineDenied);
        socket.on('RIDE_OFFER', handleRideOffer);
        socket.on('TAXI_RIDE_OFFER', handleTaxiRideOffer);
        socket.on('RIDE_CANCEL', handleRideCancel);
        socket.on('TRIP_COMPLETE', handleTripComplete);
        socket.on('TRIP_ERROR', handleTripError);
        socket.on('STATE_RESTORED', handleStateRestored);
        socket.on('TRIP_STATUS_UPDATE', handleTripStatusUpdate);
        // Passenger or control-centre cancellation sent straight to this driver.
        const handleTripCancelled = (data: any) => {
            acceptingTripRef.current = null;
            handleTripStatusUpdate({ ...data, status: 'CANCELLED' });
            driverSoundManager.stopDispatchAlert();
            if (data?.cancelledBy === 'DRIVER') notify('ยกเลิกงานแล้ว');
            else notify(`งานถูกยกเลิก: ${data?.reason || 'ผู้โดยสารยกเลิกการเดินทาง'}`, 'error');
        };
        socket.on('TRIP_CANCELLED', handleTripCancelled);
        socket.on('TRIP_OFF_ROUTE', handleOffRoute);

        return () => {
            socket.off('TRIP_PICKUP_CHANGED', handlePickupChanged);
            socket.off('PASSENGER_LIVE', handlePassengerLive);
            socket.off('PASSENGER_LIVE_ENDED', handlePassengerLiveEnded);
            socket.off('SESSION_READY', handleSessionReady);
            socket.off('ADMIN_MANUAL_ASSIGNMENT', handleAssigned);
            socket.off('DRIVER_ONLINE_DENIED', handleOnlineDenied);
            socket.off('RIDE_OFFER', handleRideOffer);
            socket.off('TAXI_RIDE_OFFER', handleTaxiRideOffer);
            socket.off('RIDE_CANCEL', handleRideCancel);
            socket.off('TRIP_COMPLETE', handleTripComplete);
            socket.off('TRIP_ERROR', handleTripError);
            socket.off('STATE_RESTORED', handleStateRestored);
            socket.off('TRIP_STATUS_UPDATE', handleTripStatusUpdate);
            socket.off('TRIP_CANCELLED', handleTripCancelled);
            socket.off('TRIP_OFF_ROUTE', handleOffRoute);
        };
    }, []);

    // --- GPS TRACKING ---
    useEffect(() => {
        if (!isOnline) return;
        // One watcher for the whole shift. Going online happens at the first real position, never a made-up one.
        let sentAt = 0;
        let sentBusy: boolean | null = null;
        const id = watchPosition((loc) => {
            lastGpsRef.current = loc;
            setDriverData(prev => prev ? { ...prev, location: loc } : undefined);
            const busy = isBusyRef.current;
            // While an offer is on screen the driver is out of the queue; "IDLE" would put them back in.
            if (!busy && hasOfferRef.current) return;
            if (busy === sentBusy && Date.now() - sentAt < GPS_SEND_MS) return;
            sentAt = Date.now();
            sentBusy = busy;
            socket.emit('DRIVER_UPDATE_STATUS', { status: busy ? 'BUSY' : 'IDLE', location: loc });
        }, () => {
            // Without a position no job can arrive, so do not show "online". A job in hand stays open.
            setDriverData(prev => prev && !isWorking(prev.status) ? { ...prev, status: undefined } as unknown as Driver : prev);
            notify('เปิด GPS และอนุญาตตำแหน่งก่อน จึงจะรับงานได้', 'error');
        });
        return () => {
            lastGpsRef.current = null;
            clearWatch(id);
        };
    }, [isOnline]);

    useEffect(() => {
        // Alert only. The socket handlers own hasNewJob: deriving it from isBusy hid new offers
        // (the driver is still IDLE then) and re-opened the offer for a restored trip.
        if (!hasNewJob) return;
        if (window.navigator.vibrate) window.navigator.vibrate([200, 100, 200, 100, 500]);
        triggerBackgroundAlert('งานใหม่เข้า! 🛵', 'มีผู้โดยสารเรียกรถ แตะเพื่อดูงาน');
    }, [hasNewJob]);

    const handleStartWork = () => {
        driverSoundManager.unlockAudio();
        // Job alerts in the background need this; browsers only allow asking after a tap.
        if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
        setDriverData(prev => ({
            id: prev?.id || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_driver_id') || 'driver' : 'driver'),
            name: prev?.name || regForm.name || 'พาร์ทเนอร์คนขับ',
            plate: prev?.plate || regForm.plate || '',
            photoUrl: prev?.photoUrl || regForm.profilePic || undefined,
            status: 'IDLE',
            location: MAP_CENTER,
            earnings: prev?.earnings ?? 0,
            totalTrips: prev?.totalTrips ?? 0,
            rating: prev?.rating ?? 5.0,
            lastTripTime: Date.now(),
            joinedQueueTime: Date.now(),
        }));
    };

    const handleStopWork = () => {
        driverSoundManager.stopDispatchAlert();
        socket.emit('DRIVER_UPDATE_STATUS', { status: 'OFFLINE' });
        // Keep the profile, so the name and plate stay on the offline screen.
        setDriverData(prev => prev ? { ...prev, status: undefined } as unknown as Driver : undefined);
    };

    // --- TRIP ACTIONS (match backend socket protocol: TRIP_* with { tripId }) ---
    // Backend identifies the driver from JWT, tripId must be the real trip id.
    const activeTripId = activeJob?.tripId || currentTripId || matchedRider?.id;

    const handleAcceptJob = () => {
        driverSoundManager.stopDispatchAlert();
        if (!activeTripId) {
            notify('ไม่พบข้อมูลทริป กรุณารอรับงานใหม่', 'error');
            return;
        }
        if (activeJob?.serviceType === 'TAXI' && activeJob?.offerId) {
            socket.emit('TAXI_OFFER_ACCEPT', { offerId: activeJob.offerId, tripId: activeTripId });
        } else {
            socket.emit('TRIP_ACCEPT', { driverId: driverData?.id, tripId: activeTripId });
        }
        acceptingTripRef.current = activeTripId;
        setHasNewJob(false);
        setTripPhase('TO_PICKUP');
        setDriverData(prev => prev ? { ...prev, status: 'MATCHED' } : undefined);
    };

    const handleExpiredOffer = () => {
        driverSoundManager.stopDispatchAlert();
        setHasNewJob(false);
        setMatchedRider(undefined);
        setActiveJob(null);
        notify('หมดเวลารับงานนี้แล้ว');
    };

    const confirmStopWork = async () => {
        if (await askConfirm({ title: 'พักงานตอนนี้?', body: 'คุณจะออกจากคิวและไม่ได้รับงานใหม่', confirmLabel: 'พักงาน', cancelLabel: 'รับงานต่อ' })) handleStopWork();
    };

    const confirmCancelTrip = async () => {
        if (await askConfirm({ title: 'ยกเลิกงานนี้?', body: 'ผู้โดยสารกำลังรอคุณอยู่', confirmLabel: 'ยกเลิกงาน', cancelLabel: 'ทำงานต่อ' })) handleCancelTrip();
    };

    const confirmCompleteJob = async () => {
        if (await askConfirm({ title: 'จบงานนี้?', body: 'กดเมื่อผู้โดยสารลงรถแล้ว', confirmLabel: 'จบงาน', cancelLabel: 'ยังไม่ถึง' })) handleCompleteJob();
    };

    // Leaves the job only when the server confirms (TRIP_CANCELLED), so it can never stay open on one side.
    const handleCancelTrip = () => {
        if (activeTripId) socket.emit('TRIP_DRIVER_CANCEL', { tripId: activeTripId });
    };

    const handleRejectJob = () => {
        driverSoundManager.stopDispatchAlert();
        if (activeJob?.serviceType === 'TAXI' && activeJob?.offerId) {
            socket.emit('TAXI_OFFER_REJECT', { offerId: activeJob.offerId, tripId: activeTripId });
        } else if (activeTripId) {
            socket.emit('TRIP_REJECT', { tripId: activeTripId });
        }
        setHasNewJob(false);
        setMatchedRider(undefined);
        setActiveJob(null);
        setOffRouteAlert(null);
        setDriverData(prev => prev ? { ...prev, status: 'IDLE' } : undefined);
    };

    /** The last real GPS point, or nothing: the server treats a missing point as unverified. */
    const gpsPoint = () => {
        const loc = lastGpsRef.current;
        return loc ? { lat: loc.lat, lng: loc.lng, accuracyMeters: Math.round(loc.accuracy ?? 0) || undefined } : {};
    };

    const handleArrivedPickup = () => {
        if (activeTripId) {
            socket.emit('TRIP_DRIVER_ARRIVED', {
                tripId: activeTripId,
                ...gpsPoint(),
                clientTimestamp: Date.now(),
            });
        }
        setTripPhase('AT_PICKUP');
    };

    const handleStartTrip = () => {
        if (activeTripId) socket.emit('TRIP_START', { tripId: activeTripId, codeConfirmed: Boolean(activeJob?.boardingCode) });
        setTripPhase('TO_DEST');
    };

    const handleCompleteJob = () => {
        if (activeTripId) socket.emit('TRIP_COMPLETE', { tripId: activeTripId, ...gpsPoint() });
        // Show the passenger rating screen for this trip (no money on the driver screen, GP 0%).
        const doneId = activeJob?.tripId || activeTripId;
        if (doneId) {
            setCompletedTrip({ tripId: doneId, passengerName: activeJob?.passengerName });
        }
        setMatchedRider(undefined);
        setActiveJob(null);
        setOffRouteAlert(null);
        setDriverData(prev => prev ? { ...prev, status: 'IDLE' } : undefined);
    };

    // --- VIEWS ---

    if (switchCode) {
        return (
            <SwitchGate
                code={switchCode}
                onCancel={() => setSwitchCode(null)}
                onPin={(phone) => {
                    sessionStorage.removeItem('gozipp_explicit_switch');
                    localStorage.setItem('gozipp_saved_phone', phone);
                    localStorage.setItem('gozipp_has_pin', 'true');
                    setPhoneNumber(phone);
                    setPinCode('');
                    setAuthStep('LOGIN_PIN');
                    setSwitchCode(null);
                }}
                onSession={(data) => {
                    setPhoneNumber(data.user.phone);
                    openDashboard(data);
                    if (!data.hasPin) {
                        localStorage.removeItem('gozipp_has_pin');
                        setRegistrationToken(data.user.id);
                        setAuthStep('SETUP_PIN');
                    }
                    setSwitchCode(null);
                }}
            />
        );
    }

    if (authStep === 'ONBOARDING') {
        return (
            <div className="flex flex-col justify-between gz-screen bg-black font-kanit selection:bg-[#39B54A]/30 relative overflow-hidden text-white">
                {/* Header Action: Install PWA Button */}
                <div className="absolute top-5 right-5 z-30">
                    <InstallPwaPrompt mode="button" />
                </div>

                {/* Main Content Area (Logo + Slogans) */}
                <div className="flex-1 flex flex-col items-center justify-start mt-0 space-y-2 relative z-10 w-full pt-8">
                    {/* Background SVG Cityscape */}
                    <div className="absolute bottom-0 left-0 right-0 h-[45vh] pointer-events-none z-0 overflow-hidden flex items-end w-full">
                        <div className="absolute inset-0 bg-gradient-to-t from-black via-transparent to-black z-10"></div>
                        <img src="/bg-city-realistic.png" alt="Cityscape" className="w-full h-full object-cover object-bottom opacity-80 mix-blend-screen" />
                    </div>

                    {/* Radial glow background wrapper */}
                    <div className="relative flex items-center justify-center w-48 h-48 mx-auto mix-blend-screen">
                        <div 
                            className="absolute inset-0 rounded-full pointer-events-none scale-125"
                            style={{
                                background: 'radial-gradient(circle, rgba(163,255,63,0.12) 0%, transparent 65%)'
                            }}
                        />
                        <img 
                            src="/logo-gozipp.png" 
                            alt="GOZIPP Logo" 
                            className="w-40 h-auto relative z-10 object-contain contrast-125"
                        />
                    </div>
                    
                    {/* Texts */}
                    <div className="space-y-2.5 text-center mt-2 relative z-10 px-4">
                        <h1 className="text-3xl lg:text-4xl font-extrabold text-white tracking-tight drop-shadow-lg">
                            พาร์ทเนอร์คนขับ GOZIPP
                        </h1>
                        <p className="text-gray-100 font-medium text-lg drop-shadow-md">
                            เพิ่มโอกาสรับงาน เข้าถึงผู้โดยสารจริงในพื้นที่
                        </p>
                        <p className="text-gray-400 font-medium text-sm drop-shadow">
                            สมัครครั้งแรกด้วย OTP จากนั้นเข้าใช้งานด้วย PIN
                        </p>
                    </div>
                </div>

                {/* Actions Area - Glassmorphism Dock */}
                <div className="relative z-20 w-full flex flex-col space-y-4 bg-black/40 backdrop-blur-2xl border-t border-white/5 px-6 pt-6 pb-8 shadow-[0_-20px_40px_rgba(0,0,0,0.5)]">
                    {/* Primary Action */}
                    <button
                        onClick={() => { setAuthStep('REGISTER'); setAuthError(''); }} 
                        className="bg-gradient-to-b from-[#4ADE80] to-[#22C55E] text-black font-extrabold w-full py-4 rounded-3xl text-lg flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(57,181,74,0.2)] hover:shadow-[0_0_30px_rgba(57,181,74,0.4)] border border-white/20 transition-all hover:scale-[1.02] active:scale-[0.98]"
                    >
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                        </svg>
                        ลงทะเบียนใช้งาน
                    </button>

                    {/* Divider */}
                    <div className="flex items-center w-full px-2 mt-2">
                        <div className="flex-1 h-px bg-white/5"></div>
                        <span className="px-4 text-sm font-medium text-gray-400 tracking-wide">หรือ</span>
                        <div className="flex-1 h-px bg-white/5"></div>
                    </div>

                    {/* Footer Link */}
                    <div className="text-center pt-2">
                        <p className="text-gray-400 font-medium text-sm mb-4 tracking-wide text-balance">มีบัญชีอยู่แล้ว?</p>
                        <button
                            onClick={() => { setAuthStep('LOGIN'); setAuthError(''); }} 
                            className="w-full bg-white/5 border border-white/5 text-white font-bold py-3.5 rounded-3xl text-lg backdrop-blur-sm transition-colors shadow-sm hover:bg-white/10 active:scale-[0.98]"
                        >
                            เข้าสู่ระบบ
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (authStep === 'LOGIN') {
        return (
            <div className="flex flex-col justify-between gz-screen bg-black font-kanit selection:bg-[#39B54A]/30 relative overflow-hidden text-white">
                <div className="absolute top-6 right-6 z-30">
                    <InstallPwaPrompt mode="button" />
                </div>

                {/* Back Button */}
                <div className="absolute top-6 left-6 z-30">
                    <button
                        onClick={() => { setAuthStep('ONBOARDING'); setAuthError(''); }}
                        className="w-12 h-12 bg-white/5 border border-white/5 text-white rounded-full flex items-center justify-center transition-colors backdrop-blur-2xl shadow-sm hover:bg-white/10"
                        aria-label="กลับ"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                        </svg>
                    </button>
                </div>

                {/* Main Container */}
                <div className="flex-1 flex flex-col justify-start mt-8 relative z-10 w-full overflow-y-auto">
                    {/* Background Cityscape */}
                    <div className="absolute top-0 left-0 right-0 h-[40vh] pointer-events-none z-0 overflow-hidden flex items-end">
                        <div className="absolute inset-0 bg-gradient-to-t from-black via-transparent to-black z-10"></div>
                        <img src="/bg-city-realistic.png" alt="Cityscape" className="w-full h-full object-cover object-bottom opacity-80" />
                    </div>

                    {/* Compact Logo */}
                    <div className="mx-auto w-32 h-32 flex items-center justify-center relative z-20 mix-blend-screen mt-[2vh] mb-2">
                        <div 
                            className="absolute inset-0 rounded-full pointer-events-none"
                            style={{
                                background: 'radial-gradient(circle, rgba(163,255,63,0.15) 0%, transparent 70%)'
                            }}
                        />
                        <img 
                            src="/logo-gozipp.png" 
                            className="w-28 h-auto object-contain relative z-10 contrast-125" 
                            alt="GOZIPP" 
                        />
                    </div>

                    {/* Form Container */}
                    <div className="w-full max-w-sm mx-auto px-6 relative z-20 flex flex-col">
                        <div className="text-center mb-6">
                            <h2 className="text-3xl font-extrabold text-white tracking-tight mb-1">เข้าสู่ระบบ</h2>
                            <p className="text-[#A3FF3F] text-xs font-bold tracking-[0.2em] uppercase">Driver Partner Portal</p>
                        </div>

                        {authError && (
                            <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-2xl mb-4 text-sm flex items-center gap-2 backdrop-blur-md">
                                <span>⚠️</span> {authError}
                            </div>
                        )}

                        <div className="space-y-4">
                            <div className="relative group">
                                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                                    <span className="text-gray-400 text-lg group-focus-within:text-[#A3FF3F] transition-colors">📞</span>
                                </div>
                                <input
                                    className="w-full bg-white/5 border border-white/10 focus:border-[#A3FF3F] focus:ring-1 focus:ring-[#A3FF3F] text-white py-4 pl-12 pr-4 rounded-2xl text-lg font-bold outline-none transition-all placeholder:text-gray-400 backdrop-blur-xl"
                                    value={phoneNumber}
                                    onChange={e => { setPhoneNumber(e.target.value); setAuthError(''); }}
                                    placeholder="0812345678 (10 หลัก)"
                                    type="tel"
                                    maxLength={10}
                                />
                            </div>

                            <button
                                id="driver-send-otp-btn"
                                onClick={handleLoginPhone}
                                disabled={isLoading || !phoneNumber}
                                className="w-full bg-gradient-to-b from-[#4ADE80] to-[#22C55E] text-black font-extrabold py-4 rounded-2xl text-lg shadow-[0_0_20px_rgba(57,181,74,0.2)] hover:shadow-[0_0_30px_rgba(57,181,74,0.4)] border border-white/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
                            >
                                {isLoading ? 'กำลังดำเนินการ...' : 'ถัดไป / เข้าสู่ระบบ'}
                            </button>
                        </div>

                        <div className="text-center mt-6">
                            <button 
                                onClick={() => { setAuthStep('REGISTER'); setAuthError(''); }} 
                                className="text-gray-400 font-bold text-sm hover:text-[#A3FF3F] transition-colors"
                            >
                                ลงทะเบียนพาร์ทเนอร์ใหม่
                            </button>
                        </div>

                        <div className="flex flex-col gap-3 mt-6 w-full">
                            <button 
                                onClick={() => window.location.href = `${API_BASE_URL}/api/v1/auth/line?type=DRIVER`} 
                                className="w-full bg-[#06C755] hover:bg-[#00B900] text-white py-3.5 rounded-2xl font-bold flex items-center justify-center gap-3 transition-all shadow-lg active:scale-95"
                            >
                                <img src="https://upload.wikimedia.org/wikipedia/commons/4/41/LINE_logo.svg" alt="LINE" className="w-5 h-5 brightness-0 invert" />
                                LINE Login
                            </button>
                        </div>
                    </div>
                </div>

                <div className="p-4 text-center relative z-10 text-xs text-gray-400 font-bold tracking-widest uppercase">
                    GOZIPP DRIVER PARTNER PLATFORM
                </div>
            </div>
        );
    }

    if (authStep === 'REGISTER') {
        const totalSteps = 6;

        const zones = ['Asoke', 'Silom', 'Rangsit', 'Ladprao', 'Victory Monument', 'Bangna', 'Rama 9', 'Sukhumvit'];
        const shifts = ['Morning', 'Afternoon', 'Evening', 'Night', 'Anytime'];
        const serviceTypes = ['Passenger Ride', 'Express Delivery', 'Document Delivery', 'Corporate Ride'];
        const trainingModules = [
            { id: 'SAFETY', title: 'Safety Rules', icon: '🛡️', desc: 'กฎความปลอดภัยพื้นฐาน' },
            { id: 'ACCEPT_JOB', title: 'Accept Jobs', icon: '📲', desc: 'วิธีการรับและส่งงาน' },
            { id: 'DRESS_CODE', title: 'Dress Code', icon: '👕', desc: 'การแต่งกายที่ถูกต้อง' },
            { id: 'CANCEL', title: 'Cancellation', icon: '⚠️', desc: 'นโยบายการยกเลิกงาน' }
        ];

        return (
            <div className="flex flex-col h-full bg-slate-50 text-slate-900 font-sans overflow-hidden">
                {/* Header with Progress */}
                <div className="px-5 py-4 border-b border-slate-200 bg-white sticky top-0 z-20 shadow-sm">
                    <div className="flex items-center gap-4 mb-4">
                        <button onClick={() => regStep > 1 ? setRegStep(regStep - 1) : setAuthStep('LOGIN')} aria-label="ย้อนกลับ" className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition-colors">←</button>
                        <div>
                            <h2 className="text-xl font-bold text-slate-800">สมัครเป็นพาร์ทเนอร์</h2>
                            <p className="text-xs text-slate-600 font-bold ">ขั้นที่ {regStep} จาก {totalSteps}: {
                                regStep === 1 ? 'ข้อมูลส่วนตัว' : 
                                regStep === 2 ? 'รูปโปรไฟล์' : 
                                regStep === 3 ? 'เอกสารยืนยัน' : 
                                regStep === 4 ? 'พื้นที่และเวลา' : 
                                regStep === 5 ? 'คอร์สอบรม' : 'รอการอนุมัติ'
                            }</p>
                        </div>
                    </div>
                    {/* Progress Bar */}
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden flex">
                        <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${(regStep / totalSteps) * 100}%` }}></div>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto p-6">
                    {regStep === 1 && (
                        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-300">
                            {authError && (
                                <div className="bg-red-500/10 border border-red-500/30 text-red-600 px-4 py-3 rounded-2xl text-sm flex items-center gap-2">
                                    <span>⚠️</span> {authError}
                                </div>
                            )}
                            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                                <div>
                                    <label className="text-xs font-bold text-emerald-700 uppercase mb-2 block">เบอร์โทรศัพท์มือถือ * (รับรหัส OTP)</label>
                                    <input
                                        className="w-full bg-slate-50 border-2 border-slate-200 focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={phoneNumber}
                                        onChange={e => { setPhoneNumber(e.target.value); setAuthError(''); }}
                                        placeholder="0812345678 (10 หลัก)"
                                        type="tel"
                                        maxLength={10}
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-slate-600 uppercase mb-2 block">ชื่อ-นามสกุล *</label>
                                    <input
                                        className="w-full bg-slate-50 border-2 border-transparent focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={regForm.name}
                                        onChange={e => { setRegForm({ ...regForm, name: e.target.value }); setAuthError(''); }}
                                        placeholder="ชื่อจริง ภาษาไทย"
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-slate-600 uppercase mb-2 block">ชื่อเล่น</label>
                                    <input
                                        className="w-full bg-slate-50 border-2 border-transparent focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={regForm.nickname}
                                        onChange={e => setRegForm({ ...regForm, nickname: e.target.value })}
                                        placeholder="เรียกในแอป"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-emerald-700 uppercase mb-2 block">ป้ายทะเบียนรถมอเตอร์ไซค์ *</label>
                                    <input
                                        className="w-full bg-slate-50 border-2 border-slate-200 focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={regForm.plate}
                                        onChange={e => setRegForm({ ...regForm, plate: e.target.value })}
                                        placeholder="เช่น 1กข 1234 กทม."
                                        required
                                    />
                                </div>
                                <div>
                                    <label htmlFor="reg-vest" className="text-xs font-bold text-slate-600 uppercase mb-2 block">เบอร์เสื้อวิน (ถ้ามี)</label>
                                    <input
                                        id="reg-vest"
                                        className="w-full bg-slate-50 border-2 border-transparent focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={regForm.vestNumber}
                                        onChange={e => setRegForm({ ...regForm, vestNumber: e.target.value.replace(/[^0-9A-Za-zก-ฮ/-]/g, '') })}
                                        maxLength={10}
                                        placeholder="เช่น 12"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-slate-600 uppercase mb-2 block">LINE ID (ไม่บังคับ)</label>
                                    <input
                                        className="w-full bg-slate-50 border-2 border-transparent focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                        value={regForm.lineId}
                                        onChange={e => setRegForm({ ...regForm, lineId: e.target.value })}
                                        placeholder="@line_id"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-slate-600 uppercase mb-2 block">เลือกสังกัดวินมอเตอร์ไซค์ (Win Community)</label>
                                    <div className="relative">
                                        <input
                                            className="w-full bg-slate-50 border-2 border-transparent focus:border-emerald-500 focus:bg-white rounded-2xl p-4 text-lg font-bold outline-none transition-all"
                                            value={stationSearch}
                                            onChange={e => {
                                                setStationSearch(e.target.value);
                                                setShowStationList(true);
                                            }}
                                            onFocus={() => setShowStationList(true)}
                                            placeholder="พิมพ์ค้นหาชื่อวิน เช่น ตลาดกลาง"
                                        />
                                        {showStationList && (
                                            <div className="absolute left-0 right-0 mt-2 bg-white border border-slate-200 rounded-2xl shadow-xl max-h-60 overflow-y-auto z-30">
                                                {filteredStations.length > 0 ? (
                                                    filteredStations.map(station => (
                                                        <div
                                                            key={station.id}
                                                            onClick={() => handleSelectStation(station)}
                                                            className="p-4 hover:bg-slate-50 cursor-pointer font-bold text-slate-700 border-b border-slate-100 last:border-0 text-left"
                                                        >
                                                            {station.name} ({station.id})
                                                        </div>
                                                    ))
                                                ) : (
                                                    stationSearch && (
                                                        <div
                                                            onClick={handleCreateStation}
                                                            className="p-4 hover:bg-slate-50 cursor-pointer font-bold text-emerald-700 flex justify-between items-center text-left"
                                                        >
                                                            <span>➕ สร้างวินใหม่: "{stationSearch}"</span>
                                                            <span className="text-xs bg-emerald-50 text-emerald-700 px-2 py-1 rounded">สร้างใหม่</span>
                                                        </div>
                                                    )
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    {regForm.winId && (
                                        <div className="mt-2 p-3 bg-emerald-50 text-emerald-800 rounded-2xl border border-emerald-100 flex items-center justify-between text-sm">
                                            <div className="text-left">
                                                <div className="font-bold">{regForm.winName}</div>
                                                <div className="text-xs font-mono text-emerald-700">รหัสวิน: {regForm.winId}</div>
                                            </div>
                                            <span className="text-xl">🛵</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                            <ConsentCheckboxes theme="light" onChange={setAcceptTerms} />
                            <button 
                                onClick={() => { setAuthStep('LOGIN'); setAuthError(''); }}
                                className="w-full text-slate-600 hover:text-slate-700 text-sm font-bold py-2 font-kanit transition-colors"
                            >
                                มีบัญชีพาร์ทเนอร์อยู่แล้ว? เข้าสู่ระบบ →
                            </button>
                        </div>
                    )}

                    {regStep === 2 && (
                        <div className="flex flex-col items-center py-10 animate-in fade-in zoom-in duration-500">
                            <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                id="avatar-upload"
                                onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const url = await handleFileUpload(file, 'PROFILE');
                                    if (url) setRegForm(prev => ({ ...prev, profilePic: url }));
                                }}
                            />
                            <div
                                onClick={() => document.getElementById('avatar-upload')?.click()}
                                className="w-48 h-48 bg-white rounded-[3.5rem] border-8 border-white shadow-2xl flex items-center justify-center text-6xl relative overflow-hidden group cursor-pointer transition-transform hover:scale-105"
                                style={{ backgroundImage: regForm.profilePic ? `url(${regForm.profilePic})` : 'none', backgroundSize: 'cover' }}
                            >
                                {!regForm.profilePic && <span className="text-slate-200">👤</span>}
                                <div className="absolute inset-0 bg-emerald-500/80 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                    <span className="text-white text-3xl">📸</span>
                                    <span className="text-white text-xs font-bold mt-2">ถ่ายรูปใหม่</span>
                                </div>
                            </div>
                            <h3 className="mt-8 text-xl font-bold text-slate-800">รูปโปรไฟล์พาร์ทเนอร์</h3>
                            <p className="text-slate-600 text-sm mt-2 text-center max-w-[200px]">กรุณาใช้รูปหน้าตรง ไม่สวมหมวกกันน็อก หรือแว่นดำ</p>
                        </div>
                    )}

                    {regStep === 3 && (
                        <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
                            <div className="grid grid-cols-1 gap-4">
                                {[
                                    { id: 'LICENSE', title: 'ใบอนุญาตขับขี่', icon: '💳' },
                                    { id: 'VEHICLE', title: 'รูปรถคู่ใจ', icon: '🏍️' },
                                    { id: 'PLATE', title: 'ป้ายทะเบียน', icon: '🔢' }
                                ].map(doc => (
                                    <div 
                                        key={doc.id} 
                                        onClick={() => {
                                            const input = document.createElement('input');
                                            input.type = 'file';
                                            input.accept = 'image/*';
                                            input.onchange = async (e: any) => {
                                                const file = e.target.files?.[0];
                                                if (file) await handleFileUpload(file, doc.id);
                                            };
                                            input.click();
                                        }}
                                        className="bg-white p-6 rounded-3xl border-2 border-dashed border-slate-200 flex items-center justify-between hover:border-emerald-500 transition-colors cursor-pointer group"
                                    >
                                        <div className="flex items-center gap-4">
                                            <span className="text-3xl bg-slate-50 w-14 h-14 flex items-center justify-center rounded-2xl group-hover:bg-emerald-50 transition-colors">{doc.icon}</span>
                                            <div>
                                                <div className="font-bold text-slate-800">{doc.title}</div>
                                                <div className="text-xs text-slate-600 font-bold uppercase tracking-wider">Required</div>
                                            </div>
                                        </div>
                                        <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-300 group-hover:bg-emerald-100 group-hover:text-emerald-500">＋</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {regStep === 4 && (
                        <div className="space-y-8 animate-in fade-in slide-in-from-right-4 duration-300">
                            <section>
                                <label className="text-xs font-bold text-slate-600 uppercase tracking-widest mb-4 block">พื้นที่ที่ต้องการรับงาน (เลือกได้หลายพื้นที่)</label>
                                <div className="grid grid-cols-2 gap-3">
                                    {zones.map(zone => (
                                        <button
                                            key={zone}
                                            onClick={() => setRegForm(prev => ({
                                                ...prev,
                                                zones: prev.zones.includes(zone) ? prev.zones.filter(z => z !== zone) : [...prev.zones, zone]
                                            }))}
                                            className={`p-4 rounded-2xl font-bold text-sm transition-all border-2 ${regForm.zones.includes(zone) ? 'bg-emerald-500 border-emerald-500 text-white shadow-lg shadow-emerald-200' : 'bg-white border-slate-100 text-slate-600'}`}
                                        >
                                            {zone}
                                        </button>
                                    ))}
                                </div>
                            </section>

                            <section>
                                <label className="text-xs font-bold text-slate-600 uppercase tracking-widest mb-4 block">ช่วงเวลาที่สะดวก</label>
                                <div className="flex flex-wrap gap-2">
                                    {shifts.map(shift => (
                                        <button
                                            key={shift}
                                            onClick={() => setRegForm(prev => ({
                                                ...prev,
                                                shifts: prev.shifts.includes(shift) ? prev.shifts.filter(s => s !== shift) : [...prev.shifts, shift]
                                            }))}
                                            className={`px-6 py-3 rounded-full font-bold text-xs transition-all border-2 ${regForm.shifts.includes(shift) ? 'bg-slate-900 border-slate-900 text-white' : 'bg-white border-slate-100 text-slate-500'}`}
                                        >
                                            {shift}
                                        </button>
                                    ))}
                                </div>
                            </section>
                        </div>
                    )}

                    {regStep === 5 && (
                        <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300">
                            <div className="text-center mb-6">
                                <h3 className="text-xl font-bold text-slate-800">พื้นฐานการเป็นพาร์ทเนอร์</h3>
                                <p className="text-slate-600 text-sm mt-1">กรุณาอ่านและยอมรับเงื่อนไขการให้บริการ</p>
                            </div>
                            <div className="space-y-3">
                                {trainingModules.map(module => (
                                    <div 
                                        key={module.id} 
                                        onClick={() => setRegForm(prev => ({
                                            ...prev,
                                            trainingCompleted: prev.trainingCompleted.includes(module.id) ? prev.trainingCompleted.filter(m => m !== module.id) : [...prev.trainingCompleted, module.id]
                                        }))}
                                        className={`p-5 rounded-3xl border-2 transition-all cursor-pointer flex items-center gap-4 ${regForm.trainingCompleted.includes(module.id) ? 'bg-emerald-50 border-emerald-500' : 'bg-white border-slate-100'}`}
                                    >
                                        <span className="text-2xl">{module.icon}</span>
                                        <div className="flex-1">
                                            <div className="font-bold text-slate-800">{module.title}</div>
                                            <div className="text-xs text-slate-600">{module.desc}</div>
                                        </div>
                                        <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center ${regForm.trainingCompleted.includes(module.id) ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-slate-200 text-transparent'}`}>✓</div>
                                    </div>
                                ))}
                            </div>
                            <div className="bg-amber-50 border border-amber-200 p-5 rounded-3xl flex gap-4 mt-8">
                                <span className="text-2xl">⚖️</span>
                                <p className="text-xs text-amber-700 leading-relaxed font-medium">ข้าพเจ้ายอมรับเงื่อนไขการเป็นพาร์ทเนอร์ และตกลงจะปฏิบัติตามกฎระเบียบของ GOZIPP อย่างเคร่งครัด เพื่อความปลอดภัยของตนเองและผู้โดยสาร</p>
                            </div>
                        </div>
                    )}

                    {regStep === 6 && (
                        <div className="flex flex-col items-center justify-center h-full py-10 space-y-8 animate-in fade-in slide-in-from-bottom-10 duration-1000">
                            <div className="relative">
                                <div className="w-32 h-32 bg-emerald-100 rounded-full flex items-center justify-center animate-pulse">
                                    <span className="text-5xl">📄</span>
                                </div>
                                <div className="absolute -right-2 -bottom-2 w-12 h-12 bg-emerald-500 rounded-full flex items-center justify-center text-white text-2xl shadow-lg border-4 border-white">✓</div>
                            </div>
                            <div className="text-center space-y-4">
                                <h3 className="text-2xl font-bold text-slate-800">ส่งข้อมูลเรียบร้อยแล้ว</h3>
                                <p className="text-slate-500 leading-relaxed max-w-[280px] mx-auto">เราได้รับข้อมูลของคุณแล้ว เจ้าหน้าที่จะตรวจสอบเอกสารและแจ้งผลการอนุมัติภายใน 24 ชม.</p>
                            </div>
                            <div className="w-full max-w-xs bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-bold text-slate-600 uppercase">Status</span>
                                    <span className="px-3 py-1 bg-amber-100 text-amber-600 rounded-full text-xs font-bold">UNDER REVIEW</span>
                                </div>
                                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                    <div className="h-full bg-amber-400 w-2/3"></div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer Action */}
                <div className="px-5 py-4 bg-white border-t border-slate-200 shadow-[0_-4px_20px_rgba(0,0,0,0.03)]">
                    {regStep === 1 ? (
                        <div className="space-y-3">
                            <button 
                                id="driver-send-otp-btn"
                                onClick={handleRegisterAndRequestOtp}
                                disabled={!phoneNumber || !regForm.name || !regForm.plate || isLoading || !acceptTerms}
                                className="w-full bg-[#A3FF3F] hover:bg-[#B7FF57] text-[#04070B] py-5 rounded-2xl font-black text-xl shadow-xl shadow-emerald-900/20 active:scale-95 transition-all disabled:opacity-30 font-kanit"
                            >
                                {isLoading ? 'กำลังส่งรหัส OTP...' : '📲 ขอรหัส OTP เพื่อยืนยันเบอร์'}
                            </button>
                        </div>
                    ) : regStep < 5 ? (
                        <button 
                            onClick={() => setRegStep(regStep + 1)}
                            disabled={
                                (regStep === 2 && !regForm.profilePic) ||
                                (regStep === 4 && regForm.zones.length === 0)
                            }
                            className="w-full bg-[#0F172A] hover:bg-slate-800 text-white py-5 rounded-2xl font-bold text-lg shadow-xl shadow-slate-900/20 active:scale-95 transition-all disabled:opacity-30 font-kanit"
                        >
                            ถัดไป (Continue)
                        </button>
                    ) : regStep === 5 ? (
                        <button 
                            onClick={submitOnboardingData}
                            disabled={regForm.trainingCompleted.length < 4 || isLoading}
                            className="w-full bg-emerald-700 hover:bg-emerald-600 text-white py-5 rounded-2xl font-bold text-lg shadow-xl shadow-emerald-900/20 active:scale-95 transition-all disabled:opacity-30"
                        >
                            {isLoading ? 'กำลังส่งข้อมูล...' : 'ส่งข้อมูลลงทะเบียน'}
                        </button>
                    ) : (
                        <button 
                            onClick={() => setAuthStep('LOGIN')}
                            className="w-full bg-slate-100 hover:bg-slate-200 text-slate-600 py-5 rounded-2xl font-bold text-lg active:scale-95 transition-all"
                        >
                            กลับหน้าหลัก
                        </button>
                    )}
                </div>
            </div>
        );
    }

    // ... OTP Step
    if (authStep === 'OTP') {
        const otpBackStep: AuthStep = otpPurpose !== 'REGISTER' ? 'LOGIN_PIN' : regForm.name ? 'REGISTER' : 'LOGIN';
        const isReset = otpPurpose === 'RESET_PIN';
        return (
            <div className="flex flex-col justify-between gz-screen bg-slate-950 font-kanit selection:bg-[#39B54A]/30 relative overflow-y-auto text-white">

                {/* Back Button */}
                <div className="absolute top-6 left-6 z-30">
                    <button
                        onClick={() => { setAuthStep(otpBackStep); setAuthError(''); setPinCode(''); }}
                        className="w-12 h-12 bg-white/5 border border-white/5 text-white rounded-full flex items-center justify-center transition-colors backdrop-blur-2xl shadow-sm hover:bg-white/10"
                        aria-label="กลับ"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                        </svg>
                    </button>
                </div>

                {/* Main Content Area */}
                <div className="flex-1 flex flex-col justify-center items-center relative z-10 w-full px-6 max-w-sm mx-auto">
                    {!isReset && <div className="mb-6 p-5 bg-emerald-500/10 rounded-3xl text-4xl border border-emerald-500/20 shadow-2xl">
                        📲
                    </div>}
                    <div className={`text-center mb-6 ${isReset ? 'mt-20' : ''}`}>
                        <h2 className="text-3xl font-extrabold text-white tracking-tight mb-2">
                            {isReset ? 'ตั้ง PIN ใหม่' : otpPurpose === 'VERIFY_DEVICE' ? 'ยืนยันว่าเป็นคุณ' : 'ยืนยันรหัส OTP'}
                        </h2>
                        <p className="text-slate-300 text-base">
                            {otpPurpose === 'VERIFY_DEVICE' && <>เครื่องนี้ต้องยืนยันด้วย OTP ก่อนใช้ PIN<br /></>}
                            รหัส 6 หลักถูกส่งไปที่ <span className="text-[#A3FF3F] font-bold">{phoneNumber}</span>
                        </p>
                    </div>

                    {authError && (
                        <div className="w-full bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-3 rounded-2xl mb-4 text-sm flex items-center gap-2 backdrop-blur-md">
                            <span>⚠️</span> {authError}
                        </div>
                    )}

                    {/* 6 OTP Boxes */}
                    <div className="flex gap-2.5 justify-center mb-6 w-full">
                        {otpCode.map((digit, i) => (
                            <input
                                key={i}
                                id={`driver-otp-${i}`}
                                aria-label={`รหัส OTP หลักที่ ${i + 1}`}
                                autoComplete={i === 0 ? 'one-time-code' : 'off'}
                                autoFocus={i === 0}
                                type="text"
                                inputMode="numeric"
                                maxLength={1}
                                value={digit}
                                onChange={e => handleOtpChange(i, e.target.value)}
                                onKeyDown={e => handleOtpKeyDown(i, e)}
                                onPaste={handleOtpPaste}
                                className="min-w-0 max-w-12 flex-1 h-14 bg-white/5 rounded-2xl border-2 border-white/10 text-2xl font-black text-center text-white outline-none focus:border-[#A3FF3F] focus:bg-white/10 transition-all shadow-inner"
                            />
                        ))}
                    </div>

                    {isReset && (
                        <>
                            <div aria-hidden="true" className="mb-2 self-start text-base font-semibold">PIN ใหม่ 6 หลัก</div>
                            <PinInput label="PIN ใหม่ 6 หลัก" value={firstPin} onChange={setFirstPin} disabled={isLoading} autoFocus={false} />
                            <div aria-hidden="true" className="mb-2 self-start text-base font-semibold">ใส่ PIN ใหม่อีกครั้ง</div>
                            <PinInput label="ใส่ PIN ใหม่อีกครั้ง" value={pinCode} onChange={setPinCode} disabled={isLoading} autoFocus={false} />
                        </>
                    )}

                    <button
                        onClick={verifyAndLogin}
                        disabled={isLoading || otpCode.join('').length < 6 || (isReset && (firstPin.length < PIN_LENGTH || pinCode.length < PIN_LENGTH))}
                        className="w-full bg-gradient-to-b from-[#4ADE80] to-[#22C55E] text-black font-extrabold py-4 rounded-2xl text-lg shadow-[0_0_20px_rgba(57,181,74,0.2)] hover:shadow-[0_0_30px_rgba(57,181,74,0.4)] border border-white/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-40"
                    >
                        {isLoading ? 'กำลังตรวจสอบ...' : isReset ? 'บันทึก PIN ใหม่' : 'ยืนยันรหัส OTP'}
                    </button>

                    <div className="text-center mt-6">
                        {otpCountdown > 0 ? (
                            <span className="text-gray-400 text-sm">ส่งรหัสใหม่ได้ใน {otpCountdown} วินาที</span>
                        ) : (
                            <button
                                onClick={() => requestOtp(phoneNumber, otpPurpose)}
                                disabled={isLoading}
                                className="min-h-11 text-[#A3FF3F] text-sm font-bold hover:underline"
                            >
                                ส่งรหัส OTP อีกครั้ง
                            </button>
                        )}
                    </div>

                    <button
                        onClick={() => { setAuthStep(otpBackStep); setAuthError(''); setPinCode(''); }}
                        className="mt-2 min-h-11 text-slate-300 text-sm"
                    >
                        {otpPurpose === 'REGISTER' ? '← แก้ไขเบอร์โทรศัพท์' : '← กลับไปใส่ PIN'}
                    </button>
                </div>

                <div className="p-4 text-center relative z-10 text-xs text-gray-400 font-bold tracking-widest uppercase">
                    GOZIPP DRIVER PARTNER PLATFORM
                </div>
            </div>
        );
    }

    // --- SETUP PIN VIEW ---
    // Note: PIN check is now handled during login by API returning hasPin
    // if (authStep === 'DASHBOARD' && !localStorage.getItem('mywin_pin_set')) {
    //     // Optional: Trigger setup if needed
    // }

    // --- LOGIN WITH PIN VIEW ---
    if (authStep === 'LOGIN_PIN') {
        // PINs set before the 6-digit rule can be shorter; those drivers press the button.
        const handlePinLogin = async (pin: string) => {
            if (pin.length < 4) return;
            setIsLoading(true);
            setAuthError('');
            try {
                const res = await fetch(`${API_BASE_URL}/api/v1/auth/login-pin`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'omit',
                    body: JSON.stringify({ phoneNumber, pin, role: 'DRIVER' })
                });
                const data = await res.json().catch(() => ({}));
                if (res.status === 403 && data.deviceTicket) {
                    deviceTicket.current = data.deviceTicket;
                    await requestOtp(phoneNumber, 'VERIFY_DEVICE');
                    setPinCode('');
                    return;
                }
                if (!res.ok) throw new Error(data.message || 'รหัส PIN ไม่ถูกต้อง');
                openDashboard(data);
            } catch (err: any) {
                setAuthError(err.message || 'รหัส PIN ไม่ถูกต้อง');
                setPinCode(''); // Reset
            } finally {
                setIsLoading(false);
            }
        };

        return (
            <div className="flex flex-col h-full bg-slate-900 text-white p-8 items-center justify-center font-sans">
                <h2 className="text-3xl font-black mb-2 text-white font-kanit">ใส่รหัส PIN</h2>
                <p className="text-slate-400 text-sm mb-8 font-kanit">เบอร์ <span className="font-bold text-white">{phoneNumber}</span></p>
                {authError && <div className="text-red-400 mb-4 text-sm font-kanit">⚠️ {authError}</div>}

                <PinInput
                    label="รหัส PIN"
                    value={pinCode}
                    onChange={setPinCode}
                    onComplete={showRecovery ? undefined : handlePinLogin}
                    disabled={isLoading}
                />
                {!showRecovery && (
                    <button
                        onClick={() => handlePinLogin(pinCode)}
                        disabled={pinCode.length < 4 || isLoading}
                        className="min-h-14 w-full max-w-xs rounded-2xl bg-emerald-400 text-lg font-black text-slate-950 disabled:opacity-40"
                    >
                        {isLoading ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบ'}
                    </button>
                )}

                <div className="flex flex-col items-center gap-3 mt-8">
                    <button
                        onClick={handleForgotPin}
                        disabled={isLoading}
                        className="min-h-11 text-[#A3FF3F] text-base font-bold"
                    >
                        ลืม PIN? ตั้งใหม่ด้วย OTP
                    </button>
                    <button
                        onClick={handleSwitchAccount}
                        className="min-h-11 text-slate-300 text-sm"
                    >
                        เปลี่ยนเบอร์หรือเข้าสู่ระบบด้วยเบอร์อื่น →
                    </button>
                </div>

                {!showRecovery ? (
                    <button onClick={() => { setShowRecovery(true); setAuthError(''); }} className="min-h-11 text-slate-300 text-sm mt-1">
                        มีรหัสกู้จากแอดมิน (กรณีเปลี่ยนเบอร์/ซิมหาย)
                    </button>
                ) : (
                    <div className="w-full max-w-xs mt-6 bg-slate-800/80 border border-slate-700 rounded-2xl p-4 space-y-3">
                        <p className="text-slate-400 text-xs text-center leading-relaxed">
                            กรอกรหัสกู้ 8 หลักที่แอดมินให้ แล้วตั้ง PIN ใหม่ในช่องด้านบน
                        </p>
                        <input
                            type="text"
                            placeholder="รหัสกู้ 8 หลัก"
                            value={recoveryTicket}
                            onChange={e => setRecoveryTicket(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
                            className="w-full bg-slate-900 border border-slate-700 p-3 rounded-xl text-center text-lg font-black tracking-[0.3em] text-white outline-none focus:border-emerald-500 placeholder:text-slate-600 placeholder:tracking-normal placeholder:text-sm"
                        />
                        <div className="flex gap-2">
                            <button onClick={() => { setShowRecovery(false); setRecoveryTicket(''); setAuthError(''); }} className="flex-1 text-slate-500 text-sm py-3">
                                ยกเลิก
                            </button>
                            <button
                                onClick={async () => {
                                    const newPin = pinCode;
                                    if (recoveryTicket.length < 8 || newPin.length < PIN_LENGTH) {
                                        setAuthError('กรอกรหัสกู้ 8 หลักและตั้ง PIN 6 หลัก');
                                        return;
                                    }
                                    if (isWeakPin(newPin)) {
                                        setAuthError(WEAK_PIN_MESSAGE);
                                        return;
                                    }
                                    setIsLoading(true);
                                    try {
                                        const res = await fetch(`${API_BASE_URL}/api/v1/auth/pin-recovery/redeem`, {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            credentials: 'omit',
                                            body: JSON.stringify({ phoneNumber, role: 'DRIVER', ticket: recoveryTicket, newPin })
                                        });
                                        const data = await res.json();
                                        if (!res.ok) throw new Error(data.message || 'ใช้รหัสกู้ไม่สำเร็จ');
                                        setShowRecovery(false);
                                        setRecoveryTicket('');
                                        setPinCode('');
                                        setAuthError('');
                                        notify('ตั้ง PIN ใหม่สำเร็จ กรุณาเข้าสู่ระบบด้วย PIN');
                                    } catch (err: any) {
                                        setAuthError(err.message);
                                    } finally {
                                        setIsLoading(false);
                                    }
                                }}
                                disabled={isLoading}
                                className="flex-[2] bg-emerald-500 text-white font-bold py-3 rounded-xl disabled:opacity-50 text-sm"
                            >
                                ใช้รหัสกู้ตั้ง PIN ใหม่
                            </button>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // --- SETUP PIN VIEW ---
    if (authStep === 'SETUP_PIN') {
        const handleSetPin = async (pin: string) => {
            if (pin.length < PIN_LENGTH) return;
            if (!firstPin) {
                setPinCode('');
                if (isWeakPin(pin)) return setAuthError(WEAK_PIN_MESSAGE);
                setAuthError('');
                setFirstPin(pin);
                return;
            }
            if (pin !== firstPin) {
                setPinCode('');
                setFirstPin('');
                return setAuthError('PIN สองครั้งไม่ตรงกัน กรุณาตั้งใหม่');
            }
            setIsLoading(true);
            setAuthError('');
            try {
                const token = typeof window !== 'undefined' ? localStorage.getItem('gozipp_access_token') : null;
                const driverId = registrationToken || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_driver_id') : '') || useAuthStore.getState().user?.id;
                const phone = (phoneNumber || (typeof window !== 'undefined' ? localStorage.getItem('gozipp_saved_phone') || '' : '') || useAuthStore.getState().user?.phone || '').trim();

                const res = await fetch(`${API_BASE_URL}/api/v1/auth/set-pin`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(token ? { Authorization: `Bearer ${token}` } : {})
                    },
                    credentials: 'omit',
                    body: JSON.stringify({
                        pin,
                        role: 'DRIVER',
                        userId: driverId || undefined,
                        phoneNumber: phone || undefined,
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.message || 'ตั้งค่า PIN ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');

                if (data.accessToken && typeof window !== 'undefined') {
                    localStorage.setItem('gozipp_access_token', data.accessToken);
                    useAuthStore.getState().setToken(data.accessToken, data.refreshToken || null);
                }
                if (data.userId && typeof window !== 'undefined') {
                    localStorage.setItem('gozipp_driver_id', data.userId);
                }
                if (typeof window !== 'undefined') {
                    localStorage.setItem('gozipp_has_pin', 'true');
                    if (phone) localStorage.setItem('gozipp_saved_phone', phone);
                }

                setFirstPin('');
                setAuthStep('DASHBOARD');
            } catch (err: any) {
                setPinCode('');
                setAuthError(err.message || 'ตั้งค่า PIN ไม่สำเร็จ');
            } finally {
                setIsLoading(false);
            }
        };

        return (
            <div className="flex flex-col h-full bg-slate-950 text-white p-8 items-center justify-center font-sans">
                <div className="mb-6 p-5 bg-emerald-500/10 rounded-3xl text-4xl border border-emerald-500/20 shadow-2xl">🔐</div>
                <h2 className="text-3xl font-black mb-2 text-white font-kanit">{firstPin ? 'ใส่ PIN อีกครั้ง' : 'ตั้งรหัส PIN 6 หลัก'}</h2>
                <p className="text-slate-400 text-center mb-8 text-sm max-w-[280px] font-kanit">{firstPin ? 'ใส่รหัสเดิมให้ตรงกัน' : 'ใช้เข้าแอปครั้งต่อไป เลี่ยงเลขเรียงหรือเลขซ้ำ'}</p>

                {authError && <div className="text-red-400 mb-4 text-sm font-kanit">⚠️ {authError}</div>}

                <PinInput key={firstPin ? 'confirm' : 'first'} label={firstPin ? 'ใส่ PIN อีกครั้ง' : 'ตั้งรหัส PIN 6 หลัก'} value={pinCode} onChange={setPinCode} onComplete={handleSetPin} disabled={isLoading} />

                <button
                    onClick={() => handleSetPin(pinCode)}
                    disabled={pinCode.length < PIN_LENGTH || isLoading}
                    className="w-full max-w-xs bg-[#A3FF3F] hover:bg-[#B7FF57] text-[#04070B] py-5 rounded-2xl font-black text-xl shadow-2xl shadow-emerald-500/20 active:scale-95 transition-all disabled:opacity-30 font-kanit"
                >
                    {isLoading ? 'กำลังบันทึก...' : firstPin ? 'ยืนยันรหัส PIN' : 'ถัดไป'}
                </button>
            </div>
        );
    }

    // ... Pending Approval Step (Visual Refactor - Light Mode)
    if (authStep === 'PENDING') {
        return (
            <div className="flex flex-col h-full bg-white text-slate-900 p-8 items-center justify-center font-sans text-center">
                <div className="w-24 h-24 bg-amber-50 rounded-full flex items-center justify-center text-5xl mb-6 animate-pulse text-amber-500 border border-amber-100">
                    ⏳
                </div>
                <h2 className="text-2xl font-bold mb-2">รออนุมัติจากอุปกรณ์ที่เคยล็อกอินไว้</h2>
                <p className="text-slate-500 text-sm mb-8">
                    คำขอรีเซ็ต PIN ถูกส่งไปยังอุปกรณ์ที่เคยล็อกอินไว้แล้ว<br />
                    กรุณาเปิดอุปกรณ์นั้นเพื่ออนุมัติ แล้วระบบจะพาคุณกลับมาตั้ง PIN ใหม่
                </p>

                <div className="bg-slate-50 p-6 rounded-2xl w-full text-left mb-6 border border-slate-100 shadow-sm">
                    <div className="flex justify-between text-sm mb-3 pb-3 border-b border-slate-200">
                        <span className="text-slate-500">ชื่อ</span>
                        <span className="font-bold">{regForm.name}</span>
                    </div>
                    <div className="flex justify-between text-sm mb-3 pb-3 border-b border-slate-200">
                        <span className="text-slate-500">เบอร์โทร</span>
                        <span className="font-bold">{phoneNumber}</span>
                    </div>
                    <div className="flex justify-between text-sm mb-3 pb-3 border-b border-slate-200">
                        <span className="text-slate-500">สังกัดวิน</span>
                        <span className="font-bold text-emerald-600">{regForm.winName}</span>
                    </div>
                    <div className="flex justify-between text-sm">
                        <span className="text-slate-500">รหัสวิน</span>
                        <span className="font-mono text-xs bg-white px-2 py-1 rounded border border-slate-200">{regForm.winId}</span>
                    </div>
                </div>

                <div className="space-y-3 w-full">
                    <button onClick={() => { setAuthStep('SETUP_PIN'); setPinCode(''); }} className="w-full bg-slate-900 hover:bg-slate-800 text-white py-3 rounded-xl font-bold text-sm transition-colors shadow-lg">
                        ตั้ง PIN ใหม่
                    </button>
                    <button onClick={() => setAuthStep('LOGIN')} className="w-full bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 py-3 rounded-xl font-bold text-sm transition-colors">
                        กลับไปหน้าเข้าใช้งาน
                    </button>
                </div>
            </div>
        );
    }

    // --- JOB OFFER / BUSY SCREEN ---
    const showOffer = hasNewJob && Boolean(activeJob || matchedRider);
    if (isBusy || showOffer) {
        const pickup = activeJob?.pickup || matchedRider?.location;
        const destination = activeJob?.destination || matchedRider?.destination;
        // Not told where to go: the trip then carries a placeholder position, which must never be shown or driven to.
        const destinationUnknown = Boolean(activeJob?.destination.address?.includes('แจ้งคนขับเมื่อขึ้นรถ'));
        const target = tripPhase !== 'TO_DEST' ? pickup : destinationUnknown ? undefined : destination;
        const distanceTo = (point?: Location | null) =>
            driverData?.location && point ? `~${formatDist(calculateEstimatedDistanceKm(driverData.location.lat, driverData.location.lng, point.lat, point.lng))}` : undefined;

        if (showOffer) {
            return (
                <JobOffer
                    pickupAddress={activeJob?.pickup.address}
                    pickupNote={activeJob?.pickup.note}
                    destinationAddress={destinationUnknown ? undefined : activeJob?.destination.address}
                    passengerName={activeJob?.passengerName}
                    message={activeJob?.message || matchedRider?.message}
                    pickupDistance={distanceTo(pickup)}
                    tripDistance={activeJob?.distanceKm && !destinationUnknown ? `ระยะทาง ~${formatDist(activeJob.distanceKm)}` : undefined}
                    fare={activeJob?.fare}
                    metered={activeJob?.serviceType === 'TAXI'}
                    expiresAt={offerExpiresAt}
                    onAccept={handleAcceptJob}
                    onReject={handleRejectJob}
                    onExpire={handleExpiredOffer}
                />
            );
        }

        return (
            <div className="relative h-full bg-slate-950 text-white font-sans">
                <ActiveTrip
                    phase={tripPhase}
                    distance={tripPhase === 'AT_PICKUP' ? undefined : distanceTo(target)}
                    address={tripPhase === 'TO_DEST' ? (destinationUnknown ? 'ผู้โดยสารแจ้งเมื่อขึ้นรถ' : activeJob?.destination.address) : activeJob?.pickup.address}
                    pickupAddress={activeJob?.pickup.address}
                    pickupNote={activeJob?.pickup.note}
                    destinationAddress={destinationUnknown ? undefined : activeJob?.destination.address}
                    tripDistance={activeJob?.distanceKm && !destinationUnknown ? formatDist(activeJob.distanceKm) : undefined}
                    navigateTo={target && tripPhase !== 'AT_PICKUP' ? target : undefined}
                    motorcycle={activeJob?.serviceType !== 'TAXI'}
                    boardingCode={activeJob?.boardingCode}
                    passengerLive={passengerLive?.tripId === activeJob?.tripId ? passengerLive : null}
                    pickupMoved={Boolean(pickupUnseen && pickupUnseen.tripId === activeJob?.tripId)}
                    onPickupSeen={() => {
                        if (pickupUnseen) socket.emit('TRIP_PICKUP_ACK', { tripId: pickupUnseen.tripId, revision: pickupUnseen.revision });
                        setPickupUnseen(null);
                    }}
                    onCopied={(ok) => notify(ok ? 'คัดลอกพิกัดแล้ว' : 'คัดลอกไม่สำเร็จ', ok ? 'info' : 'error')}
                    passengerName={activeJob?.passengerName}
                    message={activeJob?.message || matchedRider?.message}
                    offRoute={offRouteAlert?.active ? formatDist(offRouteAlert.distanceM / 1000) : null}
                    onDismissOffRoute={() => setOffRouteAlert(null)}
                    onChat={handleChat}
                    onCancel={confirmCancelTrip}
                    onNext={tripPhase === 'TO_PICKUP' ? handleArrivedPickup : tripPhase === 'AT_PICKUP' ? handleStartTrip : confirmCompleteJob}
                    sos={
                        <SOSButton
                            userId={driverData?.id || 'driver'}
                            userType="DRIVER"
                            tripId={currentTripId}
                            currentLocation={driverData?.location || null}
                        />
                    }
                />

                {/* Chat Modal */}
                <ChatModal
                    isOpen={showChatModal}
                    onClose={() => setShowChatModal(false)}
                    tripId={currentTripId}
                    myId={driverData?.id || 'driver'}
                    myType="DRIVER"
                    counterpartName="ผู้โดยสาร"
                    counterpartAvatar={matchedRider ? `https://api.dicebear.com/7.x/avataaars/svg?seed=${matchedRider.id}` : undefined}
                />
            </div>
        );
    }

    const homeHeader = {
        name: driverData?.name || regForm.name || 'พาร์ทเนอร์คนขับ',
        plate: driverData?.plate || regForm.plate || undefined,
        photoUrl: driverData?.photoUrl || regForm.profilePic,
        onSound: () => setIsSoundModalOpen(true),
        onVehicle: () => setIsVehicleManagerOpen(true),
    };
    const performanceOverlay = showPerformance && (
        <div className="absolute inset-0 z-[60] bg-slate-950 flex flex-col text-white animate-in slide-in-from-right duration-300">
                    <div className="p-4 border-b border-slate-900 flex items-center justify-between">
                        <button onClick={() => setShowPerformance(false)} aria-label="กลับ" className="w-10 h-10 rounded-full bg-slate-900 flex items-center justify-center text-slate-400">←</button>
                        <h2 className="text-xl font-bold">ผลการทำงาน</h2>
                        <div className="w-10"></div>
                    </div>

                    <div className="flex-1 overflow-y-auto p-6 space-y-6">
                        {/* Real Earnings Card */}
                        <div className="bg-slate-900 p-6 rounded-3xl border border-slate-800">
                            <div className="text-xs text-slate-400 uppercase font-bold tracking-wider mb-2">เที่ยวงานสะสมทั้งหมด</div>
                            <div className="text-4xl font-black text-emerald-400 mb-2">
                                {Number(driverData?.totalTrips ?? 0).toLocaleString()} เที่ยว
                            </div>
                        </div>

                        {/* Stats Grid */}
                        <div className="grid grid-cols-2 gap-4">
                            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800">
                                <div className="text-xs text-slate-400 uppercase mb-1">งานที่สำเร็จ</div>
                                <div className="text-2xl font-bold text-white">{driverData?.totalTrips ?? 0} เที่ยว</div>
                            </div>
                            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800">
                                <div className="text-xs text-slate-400 uppercase mb-1">คะแนนรีวิว</div>
                                <div className="text-2xl font-bold text-yellow-400">{driverData?.rating?.toFixed(1) || '5.0'} ⭐</div>
                            </div>
                        </div>

                        {/* Recent History List */}
                        <div className="space-y-4">
                            <div className="flex justify-between items-center px-1">
                                <h3 className="text-sm font-bold text-slate-400">ประวัติการวิ่งงานล่าสุด</h3>
                                <span className="text-xs text-slate-400 font-mono">10 รายการล่าสุด</span>
                            </div>

                            {isLoadingTrips ? (
                                <div className="p-8 text-center text-slate-400 text-xs">กำลังโหลดประวัติ...</div>
                            ) : driverTrips.length === 0 ? (
                                <div className="p-8 bg-slate-900/40 rounded-2xl border border-slate-900 text-center text-slate-400 text-xs">
                                    🛵 ยังไม่มีประวัติการวิ่งงาน เริ่มรับงานเที่ยวแรกได้เลย
                                </div>
                            ) : (
                                driverTrips.map((job, i) => (
                                    <div key={job.id || i} className="bg-slate-900/50 p-4 rounded-2xl border border-slate-900 flex justify-between items-center">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center text-xs">🛵</div>
                                            <div className="text-left">
                                                <div className="text-sm font-bold text-white truncate max-w-[180px]">
                                                    {job.dest_address || job.pickup_address || 'ทริปการเดินทาง'}
                                                </div>
                                                <div className="text-xs text-slate-400">
                                                    {job.completed_at ? new Date(job.completed_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : 'เมื่อสักครู่'} • {job.passenger_name || 'ผู้โดยสาร'}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="text-right">
                                            <div className="text-xs text-emerald-500/80 font-bold uppercase">{job.status}</div>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
    );

    // --- ONLINE / SCANNING ---
    if (isOnline) {
        return (
            <div className="flex flex-col h-full bg-slate-950 text-slate-200 font-sans relative">
                {/* --- QUEUE SCORE MODAL (NEW) --- */}
                {showScoreInfo && driverData && (
                    <div className="absolute inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-6 animate-in fade-in duration-200">
                        <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl p-6 shadow-2xl relative">
                            <button
                                onClick={() => setShowScoreInfo(false)}
                                aria-label="ปิด"
                                className="absolute top-2 right-2 text-slate-200"
                            >✕</button>

                            <h3 className="text-xl font-bold text-white mb-1">คะแนนคิวของคุณ</h3>
                            <p className="text-xs text-slate-400 mb-6">ระบบจัดอันดับจาก 4 ปัจจัย (Fair Queue)</p>

                            {/* Calculate Score Live */}
                            {(() => {
                                const now = Date.now();
                                const waitMinutes = Math.floor((now - driverData.joinedQueueTime) / 60000);
                                const idleHours = ((now - driverData.lastTripTime) / 3600000).toFixed(1);
                                // Mock Score for visualization
                                const score = calculateFairnessScore(driverData, now);

                                return (
                                    <div className="space-y-4">
                                        {/* 1. Wait Time */}
                                        <div>
                                            <div className="flex justify-between text-xs mb-1">
                                                <span className="text-slate-300">เวลารอคิว ({(FAIRNESS_WEIGHTS.IDLE * 100).toFixed(0)}%)</span>
                                                <span className="text-emerald-400 font-bold">{waitMinutes} นาที</span>
                                            </div>
                                            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                                                <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, waitMinutes * 2)}%` }}></div>
                                            </div>
                                        </div>

                                        {/* 2. Recency */}
                                        <div>
                                            <div className="flex justify-between text-xs mb-1">
                                                <span className="text-slate-300">ไม่ได้วิ่งมานาน ({(FAIRNESS_WEIGHTS.RECENCY * 100).toFixed(0)}%)</span>
                                                <span className="text-blue-400 font-bold">{idleHours} ชม.</span>
                                            </div>
                                            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                                                <div className="h-full bg-blue-500" style={{ width: `${Math.min(100, parseFloat(idleHours) * 10)}%` }}></div>
                                            </div>
                                        </div>

                                        {/* 3. Trips */}
                                        <div>
                                            <div className="flex justify-between text-xs mb-1">
                                                <span className="text-slate-300">งานวันนี้ ({(FAIRNESS_WEIGHTS.TRIPS * 100).toFixed(0)}%)</span>
                                                <span className="text-amber-400 font-bold">{driverData.totalTrips} งาน</span>
                                            </div>
                                            {/* Inverse: More trips = Less Score Boost */}
                                            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                                                <div className="h-full bg-amber-500" style={{ width: `${Math.max(10, 100 - (driverData.totalTrips * 5))}%` }}></div>
                                            </div>
                                            <div className="text-xs text-slate-400 text-right mt-0.5">*ยิ่งงานน้อย ยิ่งได้แต้มเยอะ</div>
                                        </div>

                                        {/* 4. Rating */}
                                        <div>
                                            <div className="flex justify-between text-xs mb-1">
                                                <span className="text-slate-300">ดาว ({(FAIRNESS_WEIGHTS.RATING * 100).toFixed(0)}%)</span>
                                                <span className="text-yellow-400 font-bold">{driverData.rating.toFixed(1)} ⭐</span>
                                            </div>
                                            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                                                <div className="h-full bg-yellow-500" style={{ width: `${(driverData.rating / 5) * 100}%` }}></div>
                                            </div>
                                        </div>

                                        <div className="mt-4 pt-4 border-t border-slate-800 text-center">
                                            <div className="text-sm text-slate-400">คะแนนรวมปัจจุบัน</div>
                                            <div className="text-3xl font-mono font-bold text-white">{score.toFixed(1)}</div>
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                )}

                <OnlineHome
                    {...homeHeader}
                    queue={queueData}
                    joinedAt={driverData?.joinedQueueTime}
                    rating={driverData?.rating}
                    trips={driverData?.totalTrips}
                    feeNote={commissionHeadlineLabel}
                    onScore={() => setShowScoreInfo(true)}
                    onHeatmap={() => setShowDemandHeatmap(true)}
                    onStats={() => setShowPerformance(true)}
                    onStop={confirmStopWork}
                />
                {performanceOverlay}

                {/* Live Demand Heatmap overlay */}
                {showDemandHeatmap && (
                    <DemandHeatmapView
                        myLocation={driverData?.location || null}
                        serviceType={(regForm.serviceTypes || []).includes('TAXI') ? 'TAXI' : 'MOTO'}
                        onClose={() => setShowDemandHeatmap(false)}
                    />
                )}

                {/* Sound & Notification Settings Modal */}
                <SoundSettingsModal isOpen={isSoundModalOpen} onClose={() => setIsSoundModalOpen(false)} />
<VehicleManager isOpen={isVehicleManagerOpen} onClose={() => setIsVehicleManagerOpen(false)} />
<TripSummaryModal trip={completedTrip} onClose={() => setCompletedTrip(null)} />
{wellbeing.restReminder && (
    <div role="alert" className="fixed left-1/2 top-4 z-50 w-[92%] max-w-md -translate-x-1/2 rounded-2xl border border-amber-400/40 bg-slate-900/95 p-4 text-white shadow-xl">
        <div className="text-sm font-bold text-amber-300">☕ ถึงเวลาพัก</div>
        <div className="mt-1 text-sm">{wellbeing.restReminder}</div>
        <button onClick={wellbeing.dismiss} className="mt-3 w-full rounded-xl bg-slate-800 py-2 text-sm font-semibold">รับทราบ</button>
    </div>
)}
            </div>
        );
    }

    // --- DASHBOARD / OFFLINE VIEW ---
    return (
        <div className="relative h-full bg-slate-950 text-white font-sans">

            {showQrModal && <InviteSheet onClose={() => setShowQrModal(false)} />}
            {showRewards && <RewardsSheet onClose={() => setShowRewards(false)} />}

            <OfflineHome
                {...homeHeader}
                winName={queueData.winId ? queueData.winName : regForm.winName || 'ยังไม่ระบุ'}
                rating={driverData?.rating}
                trips={driverData?.totalTrips}
                feeNote={offlineCommissionBanner}
                onStats={() => setShowPerformance(true)}
                onQr={() => setShowQrModal(true)}
                onRewards={() => setShowRewards(true)}
                onAccount={() => setIsAccountOpen(true)}
                onStart={handleStartWork}
            />
            {isAccountOpen && (
                <AccountSheet
                    name={homeHeader.name}
                    phone={phoneNumber || useAuthStore.getState().user?.phone || ''}
                    onClose={() => setIsAccountOpen(false)}
                    onLogout={handleLogout}
                />
            )}
            {performanceOverlay}

            {/* Sound & Notification Settings Modal */}
            <SoundSettingsModal isOpen={isSoundModalOpen} onClose={() => setIsSoundModalOpen(false)} />
<VehicleManager isOpen={isVehicleManagerOpen} onClose={() => setIsVehicleManagerOpen(false)} />
<TripSummaryModal trip={completedTrip} onClose={() => setCompletedTrip(null)} />
{wellbeing.restReminder && (
    <div role="alert" className="fixed left-1/2 top-4 z-50 w-[92%] max-w-md -translate-x-1/2 rounded-2xl border border-amber-400/40 bg-slate-900/95 p-4 text-white shadow-xl">
        <div className="text-sm font-bold text-amber-300">☕ ถึงเวลาพัก</div>
        <div className="mt-1 text-sm">{wellbeing.restReminder}</div>
        <button onClick={wellbeing.dismiss} className="mt-3 w-full rounded-xl bg-slate-800 py-2 text-sm font-semibold">รับทราบ</button>
    </div>
)}
        </div>
    );
};

// The message layer sits outside the screens, so it survives every early return above.
const DriverApp: React.FC<DriverAppProps> = (props) => (
    <>
        <DriverScreens {...props} />
        <FeedbackHost />
    </>
);

export default DriverApp;
