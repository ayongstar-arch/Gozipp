const ROAD_FACTOR = 1.3; // city roads are about 30% longer than a straight line
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Free road-distance estimate: straight line (haversine) x 1.3. */
export function calculateEstimatedDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const s =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)) * ROAD_FACTOR;
}

/** Opens turn-by-turn navigation in the Google Maps app: a plain link, no API key and no cost. */
export const googleMapsNavUrl = (lat: number, lng: number, mode: 'driving' | 'two-wheeler'): string =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=${mode}&dir_action=navigate`;
