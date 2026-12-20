/**
 * Pure routing helpers. No browser or Vite APIs here, so the same code runs in
 * the web app and in scripts/precompute-routes.ts (Node).
 */

export interface Pt {
  lat: number;
  lng: number;
}

export type LngLat = [number, number];

export interface RouteResult {
  /** [lng, lat] pairs */
  coordinates: LngLat[];
  distanceM: number;
  durationS: number;
  /** true when this is a straight-line estimate, not a road route */
  approximate: boolean;
  source: "memory" | "session" | "precomputed" | "osrm" | "amazon" | "straight";
}

export type Provider = "osrm" | "amazon";

export interface ProviderConfig {
  provider: Provider;
  osrmUrl?: string;
  amazonKey?: string;
  amazonRegion?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const EARTH_RADIUS_M = 6_371_000;
/** Road distance is usually longer than the straight line. */
const ROAD_FACTOR = 1.3;
/** About 25 km/h average urban speed, in m/s. */
const URBAN_SPEED_MS = 25_000 / 3600;

export function haversineM(a: Pt, b: Pt): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function lineLengthM(coords: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i += 1) {
    const p = coords[i - 1]!;
    const q = coords[i]!;
    total += haversineM({ lng: p[0], lat: p[1] }, { lng: q[0], lat: q[1] });
  }
  return total;
}

export function routeKey(a: Pt, b: Pt): string {
  return `${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
}

export function straightRoute(a: Pt, b: Pt): RouteResult {
  const distanceM = Math.round(haversineM(a, b) * ROAD_FACTOR);
  return {
    coordinates: [
      [a.lng, a.lat],
      [b.lng, b.lat],
    ],
    distanceM,
    durationS: Math.round(distanceM / URBAN_SPEED_MS),
    approximate: true,
    source: "straight",
  };
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isCoord(v: unknown): v is LngLat {
  return Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]);
}

function cleanCoords(raw: unknown): LngLat[] {
  if (!Array.isArray(raw)) return [];
  const out: LngLat[] = [];
  for (const c of raw) if (isCoord(c)) out.push([c[0], c[1]]);
  return out;
}

/** Parse an OSRM /route/v1 response. Returns null if it is not a usable route. */
export function parseOsrm(json: unknown): RouteResult | null {
  const root = json as { code?: string; routes?: Array<{ geometry?: { coordinates?: unknown }; distance?: unknown; duration?: unknown }> };
  if (!root || root.code !== "Ok") return null;
  const r = root.routes?.[0];
  const coordinates = cleanCoords(r?.geometry?.coordinates);
  if (!r || coordinates.length < 2) return null;
  const distanceM = isNum(r.distance) ? r.distance : lineLengthM(coordinates);
  const durationS = isNum(r.duration) ? r.duration : distanceM / URBAN_SPEED_MS;
  return { coordinates, distanceM: Math.round(distanceM), durationS: Math.round(durationS), approximate: false, source: "osrm" };
}

/**
 * Parse an Amazon Location Routes v2 CalculateRoutes response (LegGeometryFormat "Simple").
 * Geometry comes from Routes[0].Legs[].Geometry.LineString. Distance is measured from the
 * geometry and duration comes from the route summary when present, otherwise it is estimated,
 * so a missing optional field never breaks the UI.
 */
export function parseAmazon(json: unknown): RouteResult | null {
  const root = json as {
    Routes?: Array<{
      Legs?: Array<{ Geometry?: { LineString?: unknown } }>;
      Summary?: { Distance?: unknown; Duration?: unknown };
    }>;
  };
  const r = root?.Routes?.[0];
  if (!r || !Array.isArray(r.Legs)) return null;
  const coordinates: LngLat[] = [];
  for (const leg of r.Legs) coordinates.push(...cleanCoords(leg.Geometry?.LineString));
  if (coordinates.length < 2) return null;
  const distanceM = isNum(r.Summary?.Distance) ? r.Summary.Distance : lineLengthM(coordinates);
  const durationS = isNum(r.Summary?.Duration) ? r.Summary.Duration : distanceM / URBAN_SPEED_MS;
  return { coordinates, distanceM: Math.round(distanceM), durationS: Math.round(durationS), approximate: false, source: "amazon" };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  outer?.addEventListener("abort", onAbort);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onAbort);
  }
}

/** Fetch a road route from the configured provider. Throws on any failure. */
export async function fetchRoute(a: Pt, b: Pt, cfg: ProviderConfig): Promise<RouteResult> {
  const timeoutMs = cfg.timeoutMs ?? 4000;
  if (cfg.provider === "amazon") {
    if (!cfg.amazonKey || !cfg.amazonRegion) throw new Error("Amazon routing needs an API key and region");
    const url = `https://routes.geo.${cfg.amazonRegion}.amazonaws.com/v2/routes?key=${encodeURIComponent(cfg.amazonKey)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          Origin: [a.lng, a.lat],
          Destination: [b.lng, b.lat],
          TravelMode: "Car",
          LegGeometryFormat: "Simple",
        }),
      },
      timeoutMs,
      cfg.signal,
    );
    if (!res.ok) throw new Error(`Routing failed (${res.status})`);
    const parsed = parseAmazon(await res.json());
    if (!parsed) throw new Error("Routing returned no route");
    return parsed;
  }

  const base = (cfg.osrmUrl || "https://router.project-osrm.org").replace(/\/$/, "");
  const url = `${base}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
  const res = await fetchWithTimeout(url, {}, timeoutMs, cfg.signal);
  if (!res.ok) throw new Error(`Routing failed (${res.status})`);
  const parsed = parseOsrm(await res.json());
  if (!parsed) throw new Error("Routing returned no route");
  return parsed;
}

export function formatDistance(m: number): string {
  if (!Number.isFinite(m) || m < 0) return "";
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const km = m / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatEta(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "";
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem === 0 ? `${h} h` : `${h} h ${rem} min`;
}
