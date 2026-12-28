import { Location } from '../types';

export interface EnhancedLocation extends Location {
    heading?: number;
    speed?: number;
    accuracy?: number;
    snappedToRoad?: boolean;
}

/**
 * 2D GPS Kalman Filter + Compass Bearing Calculator
 * Eliminates multipath GPS jitter under Bangkok BTS skytrains & high-rises (0 Token / 0 API Cost)
 */
export class GpsKalmanFilter {
    private lat = 0;
    private lng = 0;
    private variance = -1; // P matrix scalar
    private lastTimestamp = 0;
    private lastHeading = 0;
    private readonly minAccuracy = 3.0;
    private readonly qMetersPerSecond = 6.0; // Process noise for urban driving

    process(lat: number, lng: number, accuracy: number = 12, timestamp: number = Date.now()): EnhancedLocation {
        const acc = Math.max(accuracy || 12, this.minAccuracy);

        if (this.variance < 0) {
            this.lat = lat;
            this.lng = lng;
            this.variance = acc * acc;
            this.lastTimestamp = timestamp;
            return { lat, lng, heading: this.lastHeading, accuracy: acc };
        }

        const dtSeconds = Math.max(0.1, (timestamp - this.lastTimestamp) / 1000);
        this.lastTimestamp = timestamp;

        // Predict step: increase covariance by process noise
        this.variance += dtSeconds * this.qMetersPerSecond * this.qMetersPerSecond;

        // Update step: Kalman gain K
        const k = this.variance / (this.variance + acc * acc);
        const prevLat = this.lat;
        const prevLng = this.lng;

        this.lat += k * (lat - this.lat);
        this.lng += k * (lng - this.lng);
        this.variance = (1 - k) * this.variance;

        // Compute compass bearing if moved more than ~2 meters
        const movedDist = Math.hypot(this.lat - prevLat, this.lng - prevLng);
        if (movedDist > 0.00002) {
            this.lastHeading = calculateBearing(prevLat, prevLng, this.lat, this.lng);
        }

        return {
            lat: Number(this.lat.toFixed(6)),
            lng: Number(this.lng.toFixed(6)),
            heading: Math.round(this.lastHeading),
            accuracy: Math.round(Math.sqrt(this.variance)),
        };
    }

    reset() {
        this.variance = -1;
    }
}

export function calculateBearing(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;
    const dLon = toRad(lng2 - lng1);
    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x =
        Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Returns the Kalman-filtered GPS coordinate directly (zero public OSRM demo calls).
 */
export async function snapToNearestRoad(loc: EnhancedLocation): Promise<EnhancedLocation> {
    return loc;
}

const globalKalmanFilter = new GpsKalmanFilter();

export const getCurrentPosition = (): Promise<EnhancedLocation> => {
    return new Promise((resolve) => {
        if (!navigator.geolocation) {
            console.warn('Geolocation not supported');
            resolve({ lat: 13.7563, lng: 100.5018, heading: 0 });
            return;
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                const filtered = globalKalmanFilter.process(
                    pos.coords.latitude,
                    pos.coords.longitude,
                    pos.coords.accuracy,
                    pos.timestamp
                );
                resolve(filtered);
            },
            (err) => {
                console.warn('GPS Error', err);
                resolve({ lat: 13.7563, lng: 100.5018, heading: 0 });
            },
            { enableHighAccuracy: true, timeout: 5000 }
        );
    });
};

export const watchPosition = (cb: (loc: EnhancedLocation) => void, onDenied?: () => void): number => {
    if (!navigator.geolocation) {
        onDenied?.();
        return -1;
    }
    return navigator.geolocation.watchPosition(
        (pos) => {
            const filtered = globalKalmanFilter.process(
                pos.coords.latitude,
                pos.coords.longitude,
                pos.coords.accuracy,
                pos.timestamp
            );
            cb(filtered);
        },
        (err) => {
            console.warn('GPS Watch Error', err);
            // A timeout is normal indoors and the watch goes on; only a refusal needs the driver.
            if (err.code === err.PERMISSION_DENIED) onDenied?.();
        },
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 0 }
    );
};

export const clearWatch = (id: number) => {
    if (!navigator.geolocation) return;
    globalKalmanFilter.reset();
    navigator.geolocation.clearWatch(id);
};
