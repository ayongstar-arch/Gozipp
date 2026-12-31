/**
 * useRide.ts — Production Ride Hook (Supabase Realtime Edition)
 * Manages ride request lifecycle via Supabase database + Realtime Broadcast & Postgres Changes
 */
import { useState, useCallback, useEffect } from 'react';
import { useRideStore } from '../stores/rideStore';
import { usePassStore } from '../features/pass/passStore';
import { useAuthStore } from '../stores/authStore';
import { useUIStore } from '../stores/uiStore';
import { supabase } from '../lib/supabaseClient';
import { apiFetch } from '../services/api';
import { socket } from '../services/socket';
import { getPendingPromo, setPendingPromo } from '@/lib/pendingPromo';

export interface RideEstimate {
  tripId: string;
  fare: number;
  distance: string;
  eta: string;
}

export interface ActiveDriver {
  id: string;
  name: string;
  plate: string;
  phone: string;
  rating: number;
  eta?: string;
}

export const useRide = () => {
  const {
    setIsSearching, setActiveDriver, setCurrentTripId, resetRide, currentTripId,
    estimate, setEstimate, rideStatus, setRideStatus, setDriverLocation,
    setOffRouteAlert, setPickup, setBoardingCode,
  } = useRideStore();
  const { setToastMessage } = useUIStore();

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Setup Real-time Socket.IO subscriptions (Primary for NestJS Backend)
  useEffect(() => {
    if (!currentTripId) return;

    socket.emit('TRIP_JOIN_ROOM', { tripId: currentTripId });

    const handleTripAccept = (data: any) => {
      console.log('[Socket] TRIP_ACCEPT received:', data);
      if (data?.driver) {
        const d = data.driver;
        setActiveDriver({
          id: d.id,
          name: d.name,
          plate: d.plate,
          province: d.province,
          brand: d.brand,
          model: d.model,
          color: d.color,
          vehicleCategory: d.vehicleCategory,
          serviceType: d.serviceType,
          profilePicUrl: d.profilePicUrl,
          phone: d.phone || '',
          rating: Number(d.rating) || undefined,
          vestNumber: d.vestNumber,
          approved: d.approved,
        });
        setRideStatus('ACCEPTED');
        setIsSearching(false);
        const isTaxi = d.serviceType === 'TAXI' || (d.vehicleCategory && d.vehicleCategory !== 'MOTORCYCLE');
        const vehicleInfo = [d.brand, d.model, d.color ? `สี${d.color}` : ''].filter(Boolean).join(' ');
        setToastMessage(
          isTaxi
            ? `🚕 แท็กซี่ทะเบียน ${d.plate} ${vehicleInfo ? `(${vehicleInfo})` : ''} รับงานแล้ว! กำลังมารับคุณ`
            : `🛵 พี่วินทะเบียน ${d.plate} รับงานแล้ว! กำลังเดินทางมา...`
        );
        return;
      }
      setRideStatus('ACCEPTED');
      setIsSearching(false);
      setToastMessage('🛵 คนขับรับงานแล้ว! กำลังเดินทางมา...');
    };

    const handleStatusUpdate = (data: any) => {
      console.log('[Socket] TRIP_STATUS_UPDATE received:', data);
      if (!data?.status) return;
      setRideStatus(data.status);
      setBoardingCode(data.status === 'DRIVER_ARRIVED' ? data.boardingCode || useRideStore.getState().boardingCode : null);

      if (data.status === 'SEARCHING') {
        setIsSearching(true);
      } else {
        setIsSearching(false);
      }

      if (data.driver) {
        const d = data.driver;
        setActiveDriver({
          id: d.id,
          name: d.name,
          plate: d.plate,
          province: d.province,
          brand: d.brand,
          model: d.model,
          color: d.color,
          vehicleCategory: d.vehicleCategory,
          serviceType: d.serviceType,
          profilePicUrl: d.profilePicUrl,
          phone: d.phone || '',
          rating: Number(d.rating) || undefined,
          vestNumber: d.vestNumber,
          approved: d.approved,
        });
      }

      if (data.status === 'DRIVER_ARRIVED') {
        setToastMessage('📍 คนขับถึงจุดรับแล้ว กำลังรอคุณอยู่ครับ');
      } else if (data.status === 'IN_PROGRESS') {
        setToastMessage('🛵 เริ่มออกเดินทางไปจุดหมายแล้ว');
      } else if (data.status === 'COMPLETED') {
        setToastMessage('✅ ถึงจุดหมายแล้ว! ขอบคุณที่ใช้บริการ GOZIPP');
      } else if (data.status === 'CANCELLED') {
        setRideStatus('CANCELLED');
        setIsSearching(false);
        setActiveDriver(null);
        setToastMessage(data.cancelledBy === 'DRIVER' ? '❌ คนขับยกเลิกงานนี้ กรุณาเรียกรถใหม่อีกครั้ง' : '❌ ทริปถูกยกเลิกแล้ว');
      }
    };

    const handleLocationUpdate = (data: any) => {
      if (data?.lat && data?.lng) {
        setDriverLocation({
          lat: Number(data.lat),
          lng: Number(data.lng),
          heading: data.heading,
        });
      }
    };

    const handleTripComplete = () => {
      setRideStatus('COMPLETED');
      setIsSearching(false);
      setOffRouteAlert(null);
      setToastMessage('✅ ถึงจุดหมายแล้ว! ขอบคุณที่ใช้บริการ GOZIPP');
    };

    const handleOffRoute = (data: any) => {
      if (data?.type === 'OFF_ROUTE') {
        const metres = Number(data.distanceM) || 0;
        const distanceText = metres >= 1000 ? `${(metres / 1000).toFixed(1)} กม.` : `${Math.round(metres)} ม.`;
        setOffRouteAlert({
          active: true,
          distanceM: metres,
          thresholdM: Number(data.thresholdM) || 0,
          at: data.at,
        });
        setToastMessage(`⚠️ รถออกนอกเส้นทางที่แนะนำ (ห่าง ${distanceText})`);
      } else if (data?.type === 'BACK_ON_ROUTE') {
        setOffRouteAlert(null);
        setToastMessage('✅ รถกลับเข้าสู่เส้นทางแล้ว');
      }
    };

    // After every reconnection the server sends the trip as it is now; catch up on what was missed.
    const handleStateRestored = (data: any) => {
      if (data?.trip?.id !== currentTripId || data.trip.status === 'SEARCHING') return;
      const { pickup: known } = useRideStore.getState();
      const revision = Number(data.trip.pickup_revision) || 0;
      if (known && revision !== known.revision) {
        setPickup({
          lat: data.trip.pickup_lat, lng: data.trip.pickup_lng, address: data.trip.pickup_address, note: data.trip.pickup_note,
          revision, original: data.trip.pickup_original || undefined, acked: false,
        });
      }
      handleStatusUpdate({ status: data.trip.status, driver: data.trip.driver, boardingCode: data.trip.boarding_code });
    };
    // Our trip is no longer the active one: joining again makes the server say how it ended.
    const handleSessionReady = (data: any) => {
      if (data?.activeTripId !== currentTripId) socket.emit('TRIP_JOIN_ROOM', { tripId: currentTripId });
    };

    const handlePickupAck = (data: any) => {
      const { pickup: known } = useRideStore.getState();
      if (data?.tripId === currentTripId && known && data.revision === known.revision) setPickup({ ...known, acked: true });
    };

    socket.on('TRIP_PICKUP_ACK', handlePickupAck);
    socket.on('STATE_RESTORED', handleStateRestored);
    socket.on('SESSION_READY', handleSessionReady);
    socket.on('TRIP_ACCEPT', handleTripAccept);
    socket.on('TRIP_STATUS_UPDATE', handleStatusUpdate);
    socket.on('DRIVER_LOCATION_UPDATE', handleLocationUpdate);
    socket.on('TRIP_COMPLETE', handleTripComplete);
    socket.on('TRIP_OFF_ROUTE', handleOffRoute);

    return () => {
      socket.off('TRIP_PICKUP_ACK', handlePickupAck);
      socket.off('STATE_RESTORED', handleStateRestored);
      socket.off('SESSION_READY', handleSessionReady);
      socket.off('TRIP_ACCEPT', handleTripAccept);
      socket.off('TRIP_STATUS_UPDATE', handleStatusUpdate);
      socket.off('DRIVER_LOCATION_UPDATE', handleLocationUpdate);
      socket.off('TRIP_COMPLETE', handleTripComplete);
      socket.off('TRIP_OFF_ROUTE', handleOffRoute);
    };
  }, [currentTripId, setActiveDriver, setIsSearching, setRideStatus, setDriverLocation, setOffRouteAlert, setPickup, setBoardingCode, setToastMessage]);

  // Setup Supabase Realtime subscriptions (Secondary Fallback)
  useEffect(() => {
    if (!currentTripId) return;

    console.log('[Supabase Realtime] Subscribing to trip:', currentTripId);

    // 1. Listen for Database status changes on this specific trip
    const tripChangesChannel = supabase
      .channel(`trip-changes-${currentTripId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'trips',
          filter: `id=eq.${currentTripId}`,
        },
        async (payload) => {
          const newTrip = payload.new;
          console.log('[Supabase Realtime] Trip updated:', newTrip);

          setRideStatus(newTrip.status);
          setIsSearching(newTrip.status === 'SEARCHING');

          if (newTrip.status === 'SCHEDULED') {
            setIsSearching(false);
            setToastMessage('⏱️ บันทึกการนัดหมายวินล่วงหน้าเรียบร้อยแล้ว!');
          }

          // If driver accepted the trip, fetch driver details
          if (newTrip.status === 'ACCEPTED' && newTrip.driver_id) {
            const { data: driver } = await supabase
              .from('drivers')
              .select('id, name, plate, phone, rating')
              .eq('id', newTrip.driver_id)
              .maybeSingle();

            if (driver) {
              setActiveDriver({
                id: driver.id,
                name: driver.name,
                plate: driver.plate,
                phone: driver.phone || '',
              });
              setToastMessage('🛵 คนขับรับงานแล้ว! กำลังเดินทางมา...');
            }
          }

          if (newTrip.status === 'COMPLETED') {
            setToastMessage('✅ ถึงจุดหมายแล้ว! ขอบคุณที่ใช้บริการ GOZIPP');
            // The rating sheet closes the trip (send or skip); a timer here would close it first.
          }

          if (newTrip.status === 'CANCELLED') {
            setRideStatus('CANCELLED');
            setIsSearching(false);
            setActiveDriver(null);
            setToastMessage('❌ คนขับยกเลิกการรับงาน กำลังหาคนขับใหม่...');
          }
        }
      )
      .subscribe((status) => {
        console.log(`[Supabase Realtime] Status Updates status: ${status}`);
      });

    // 2. Listen for Driver Location Broadcasts
    const locationChannel = supabase
      .channel(`trip-tracking-${currentTripId}`)
      .on('broadcast', { event: 'location' }, (payload) => {
        const data = payload.payload;
        console.log('[Supabase Broadcast] Received location:', data);
        if (data.tripId === currentTripId) {
          setDriverLocation({
            lat: data.lat,
            lng: data.lng,
            heading: data.heading,
          });
        }
      })
      .subscribe((status) => {
        console.log(`[Supabase Realtime] Location Channel status: ${status}`);
      });

    // Clean up subscriptions on unmount/trip change
    return () => {
      console.log('[Supabase Realtime] Unsubscribing from trip:', currentTripId);
      supabase.removeChannel(tripChangesChannel);
      supabase.removeChannel(locationChannel);
    };
  }, [currentTripId, setActiveDriver, setIsSearching, setRideStatus, setDriverLocation, setToastMessage, resetRide]);

  // Request a ride
  const requestRide = useCallback(async (
    pickupLat: number,
    pickupLng: number,
    pickupAddress: string,
    destLat: number,
    destLng: number,
    destAddress: string,
    isEmergency = false,
    options?: {
      scheduledAt?: string;
      preferredDriverId?: string;
      pickupNote?: string;
      serviceType?: string;
      taxiCategory?: string;
    }
  ): Promise<boolean> => {
    setIsLoading(true);
    setError(null);

    try {
      const currentUser = useAuthStore.getState().user;
      const rawId = (currentUser?.id && currentUser.id.trim() !== '')
        ? currentUser.id.trim()
        : (typeof window !== 'undefined'
          ? (localStorage.getItem('gozipp_passenger_id') ||
             localStorage.getItem('mywin_passenger_id') ||
             currentUser?.phone ||
             localStorage.getItem('gozipp_saved_phone') ||
             '').trim()
          : '');
      const passengerId = rawId || undefined;

      const payload: Record<string, any> = {
        pickupLat,
        pickupLng,
        pickupAddress,
        pickupNote: options?.pickupNote,
        destLat,
        destLng,
        destAddress,
        isEmergency,
        serviceType: options?.serviceType || 'MOTO',
        taxiCategory: options?.taxiCategory,
        scheduledAt: options?.scheduledAt,
        preferredDriverId: options?.preferredDriverId,
        // Coupons discount points, so keep them unused while rides are covered by a pass.
        promoCode: usePassStore.getState().pass?.enabled ? undefined : getPendingPromo(),
      };
      if (passengerId) {
        payload.passengerId = passengerId;
      }

      const clientKey = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `idemp-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

      const data = await apiFetch('/api/v1/passenger/ride/request', {
        method: 'POST',
        headers: {
          'Idempotency-Key': clientKey,
        },
        body: JSON.stringify(payload),
      });

      setEstimate({
        tripId: data.tripId,
        fare: data.fare,
        distance: data.distance,
        eta: data.eta,
        creditsUsed: data.creditsUsed,
        pointsChargeStatus: data.pointsChargeStatus,
        pricingSnapshot: data.pricingSnapshot,
      });
      setCurrentTripId(data.tripId);
      setPickup({ lat: pickupLat, lng: pickupLng, address: pickupAddress, note: options?.pickupNote, revision: 0 });
      if (payload.promoCode) setPendingPromo(null); // coupon is used by this trip
      const isSched = data.status === 'SCHEDULED';
      setIsSearching(!isSched);
      setRideStatus(data.status || 'SEARCHING');

      return true;
    } catch (err: any) {
      setError(err.message);
      setToastMessage('❌ ' + err.message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [setCurrentTripId, setIsSearching, setEstimate, setRideStatus, setPickup, setToastMessage]);

  // Cancel a ride
  const cancelRide = useCallback(async (): Promise<void> => {
    if (!currentTripId) return;

    // Honor the trip's captured Pricing R1.0 snapshot refund rule on cancellation.
    const snap = useRideStore.getState().estimate?.pricingSnapshot;
    const cancelRule = snap?.cancelRefundRule || 'REFUND_BEFORE_ARRIVAL';
    const chargedPts = useRideStore.getState().estimate?.creditsUsed;
    const keepsPointsOnArrival =
      cancelRule === 'REFUND_BEFORE_ARRIVAL' && (chargedPts === undefined || chargedPts > 0);
    if (rideStatus === 'DRIVER_ARRIVED' && keepsPointsOnArrival && typeof window !== 'undefined'
      && !window.confirm('คนขับมาถึงจุดรับแล้ว หากยกเลิกตอนนี้จะไม่ได้รับแต้มค่าบริการคืน ต้องการยกเลิกหรือไม่?')) {
      return;
    }

    let message = 'ยกเลิกการเดินทางแล้ว';
    try {
      const res = await apiFetch(`/api/v1/passenger/ride/${currentTripId}/cancel`, {
        method: 'POST',
      });
      if (res?.pointsKept) message = `ยกเลิกแล้ว (ไม่คืน ${res.pointsKept} แต้มค่าบริการ)`;
    } catch (err: any) {
      // Keep the trip on screen: the server did not confirm the cancellation.
      setToastMessage(`ยกเลิกไม่สำเร็จ: ${err?.message || 'กรุณาลองใหม่'}`);
      return;
    }

    resetRide();
    setRideStatus(null);
    setEstimate(null);
    setToastMessage(message);
  }, [currentTripId, rideStatus, resetRide, setToastMessage, setEstimate, setRideStatus]);

  // Poll ride status (primary via NestJS API, fallback via Supabase SDK)
  const pollRideStatus = useCallback(async (): Promise<void> => {
    if (!currentTripId) return;
    try {
      // 1. Primary: NestJS Production API
      const res = await apiFetch(`/api/v1/passenger/ride/${currentTripId}/status`);
      if (res?.status) {
        setRideStatus(res.status);
        setBoardingCode(res.boardingCode || null);
        // This answer has fewer details than the live one: do not replace the vest number, photo and colour.
        if (res.driver && res.driver.id !== useRideStore.getState().activeDriver?.id) {
          setActiveDriver({
            id: res.driver.id,
            name: res.driver.name,
            plate: res.driver.plate,
            phone: res.driver.phone || '',
          });
        }
        if (['TIMEOUT_NO_DRIVER', 'CANCELLED'].includes(res.status)) {
          setIsSearching(false);
          setToastMessage(res.status === 'TIMEOUT_NO_DRIVER' ? 'ยังไม่พบคนขับในขณะนี้ กรุณาลองใหม่อีกครั้ง' : 'ทริปถูกยกเลิกแล้ว');
          resetRide();
        }
        return;
      }
    } catch {
      // 2. Fallback: Supabase SDK
      try {
        const { data: trip } = await supabase
          .from('trips')
          .select('status')
          .eq('id', currentTripId)
          .maybeSingle();

        if (trip?.status) {
          setRideStatus(trip.status);
          if (['TIMEOUT_NO_DRIVER', 'CANCELLED'].includes(trip.status)) {
            setIsSearching(false);
            setToastMessage(trip.status === 'TIMEOUT_NO_DRIVER' ? 'ยังไม่พบคนขับในขณะนี้ กรุณาลองใหม่อีกครั้ง' : 'ทริปถูกยกเลิกแล้ว');
            resetRide();
          }
        }
      } catch (err) {
        console.error('Failed to poll ride status:', err);
      }
    }
  }, [currentTripId, resetRide, setIsSearching, setRideStatus, setActiveDriver, setToastMessage, setBoardingCode]);

  // Setup periodic polling fallback
  useEffect(() => {
    if (!currentTripId || rideStatus !== 'SEARCHING') return;
    const timer = window.setInterval(() => void pollRideStatus(), 7000);
    return () => window.clearInterval(timer);
  }, [currentTripId, rideStatus, pollRideStatus]);

  return {
    requestRide,
    cancelRide,
    pollRideStatus,
    estimate,
    rideStatus,
    isLoading,
    error,
  };
};
