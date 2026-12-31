import { apiFetch } from '@/services/api';
import { useRideStore } from '@/stores/rideStore';

/** Returns to the ride going on now after the app was closed or reloaded. A ride booked for later is left alone. */
export async function restoreActiveRide(): Promise<void> {
  if (useRideStore.getState().currentTripId) return;
  const res = await apiFetch('/api/v1/passenger/ride/active').catch(() => null);
  const trip = res?.trip;
  const store = useRideStore.getState();
  if (!trip?.id || store.currentTripId) return; // booked a new one meanwhile
  store.setPickup({ ...trip.pickup, revision: trip.pickupRevision, original: trip.pickupOriginal, acked: trip.pickupAcked });
  if (res.driver) store.setActiveDriver({ ...res.driver, phone: res.driver.phone || '', rating: Number(res.driver.rating) || undefined });
  store.setBoardingCode(trip.boardingCode || null);
  store.setIsSearching(trip.status === 'SEARCHING');
  store.setRideStatus(trip.status);
  store.setCurrentTripId(trip.id);
}
