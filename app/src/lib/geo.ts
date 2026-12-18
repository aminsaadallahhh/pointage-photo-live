export interface Position { latitude: number; longitude: number; accuracy: number }

/** One fresh GPS reading, or null if refused/unavailable. Never cached: a stale position proves nothing. */
export function locate(timeoutMs = 8000): Promise<Position | null> {
  return new Promise(resolve => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null), { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 });
  });
}

/** Same formula as the database (private.distance_m), for the on-screen hint only. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a));
}
