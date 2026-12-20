import {
  fetchRoute,
  routeKey,
  straightRoute,
  haversineM,
  type Pt,
  type Provider,
  type ProviderConfig,
  type RouteResult,
} from "./routingCore";

export type { Pt, RouteResult } from "./routingCore";
export { formatDistance, formatEta, routeKey } from "./routingCore";

/** Compact shape stored in demo-routes.json: c = [lng,lat][], d = metres, t = seconds. */
interface StoredRoute {
  c: [number, number][];
  d: number;
  t: number;
}

const SESSION_PREFIX = "br.route.v1:";
const FAIL_COOLDOWN_MS = 30_000;

const memory = new Map<string, RouteResult>();
const inflight = new Map<string, Promise<RouteResult>>();
const failedUntil = new Map<string, number>();

function env(name: string): string | undefined {
  const v = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[name];
  return v && v.trim() ? v.trim() : undefined;
}

function loadPrecomputed(): Record<string, StoredRoute> {
  // Optional file written by `npm run precompute-routes`. A glob never fails when it is missing.
  const files = import.meta.glob("../data/demo-routes.json", { eager: true, import: "default" }) as Record<
    string,
    Record<string, StoredRoute>
  >;
  return Object.values(files)[0] ?? {};
}

const precomputed = loadPrecomputed();

export function defaultProviderConfig(): ProviderConfig {
  const key = env("VITE_LOCATION_API_KEY");
  const forced = env("VITE_ROUTING_PROVIDER") as Provider | undefined;
  const provider: Provider = forced === "osrm" || forced === "amazon" ? forced : key ? "amazon" : "osrm";
  return {
    provider,
    osrmUrl: env("VITE_OSRM_URL"),
    amazonKey: key,
    amazonRegion: env("VITE_LOCATION_REGION") ?? "ap-south-1",
    timeoutMs: 4000,
  };
}

function readSession(key: string): RouteResult | null {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(SESSION_PREFIX + key) : null;
    if (!raw) return null;
    const s = JSON.parse(raw) as StoredRoute;
    if (!Array.isArray(s.c) || s.c.length < 2) return null;
    return { coordinates: s.c, distanceM: s.d, durationS: s.t, approximate: false, source: "session" };
  } catch {
    return null;
  }
}

function writeSession(key: string, r: RouteResult): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    const slim: StoredRoute = { c: r.coordinates.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]), d: r.distanceM, t: r.durationS };
    sessionStorage.setItem(SESSION_PREFIX + key, JSON.stringify(slim));
  } catch {
    // Storage can be full or blocked. Routes still work, just uncached across reloads.
  }
}

/**
 * Resolve a driving route. Order: memory, precomputed demo file, session cache, network provider.
 * Never throws: any failure becomes a dashed straight-line estimate flagged approximate.
 */
export async function getRoute(from: Pt, to: Pt, cfg: ProviderConfig = defaultProviderConfig()): Promise<RouteResult> {
  if (haversineM(from, to) < 5) {
    return { ...straightRoute(from, to), distanceM: 0, durationS: 0 };
  }
  const key = routeKey(from, to);

  const hit = memory.get(key);
  if (hit) return { ...hit, source: "memory" };

  const pre = precomputed[key];
  if (pre && Array.isArray(pre.c) && pre.c.length >= 2) {
    const r: RouteResult = { coordinates: pre.c, distanceM: pre.d, durationS: pre.t, approximate: false, source: "precomputed" };
    memory.set(key, r);
    return r;
  }

  const sess = readSession(key);
  if (sess) {
    memory.set(key, sess);
    return sess;
  }

  if ((failedUntil.get(key) ?? 0) > Date.now()) return straightRoute(from, to);

  const existing = inflight.get(key);
  if (existing) return existing;

  const task = fetchRoute(from, to, cfg)
    .then((r) => {
      memory.set(key, r);
      writeSession(key, r);
      return r;
    })
    .catch(() => {
      failedUntil.set(key, Date.now() + FAIL_COOLDOWN_MS);
      return straightRoute(from, to);
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

/** Test helper. */
export function __resetRoutingCache(): void {
  memory.clear();
  inflight.clear();
  failedUntil.clear();
  try {
    if (typeof sessionStorage !== "undefined") {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith(SESSION_PREFIX)) sessionStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
