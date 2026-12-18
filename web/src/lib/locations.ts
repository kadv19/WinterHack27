import { buildFixtures, type Fixtures } from "@shared/fixtures";
import type { Bundle, Location } from "@shared/contract";

let cached: Fixtures | null = null;

export function getAppFixtures(): Fixtures {
  if (!cached) {
    cached = buildFixtures({
      centerLat: Number(import.meta.env.VITE_SEED_CENTER_LAT || 12.9716),
      centerLng: Number(import.meta.env.VITE_SEED_CENTER_LNG || 77.5946),
      now: Date.now(),
    });
  }
  return cached;
}

export function getLocations(): Location[] {
  return getAppFixtures().locations;
}

export function findLocation(id: string | undefined | null): Location | undefined {
  if (!id) return undefined;
  return getLocations().find((l) => l.id === id);
}

export function locationName(id: string | undefined | null, fallback: string): string {
  return findLocation(id)?.name ?? fallback;
}

export function getPoints(): Location[] {
  return getLocations().filter((l) => l.type === "POINT");
}

export function getShelters(): Location[] {
  return getLocations().filter((l) => l.type === "SHELTER");
}

export function getHubs(): Location[] {
  return getLocations().filter((l) => l.type === "HUB");
}

export function getBundles(): Bundle[] {
  return getAppFixtures().bundles;
}

/** Shelter used by the shelter dashboard. Optional env override for live/demo deployments. */
export function getShelterForSession(): Location {
  const configured = import.meta.env.VITE_SHELTER_ID?.trim();
  const byEnv = configured ? findLocation(configured) : undefined;
  if (byEnv && byEnv.type === "SHELTER") return byEnv;
  return getShelters()[0] ?? getLocations()[0]!;
}

export function shortLocationId(id: string): string {
  return id.length <= 10 ? id : `${id.slice(0, 6)}…`;
}
