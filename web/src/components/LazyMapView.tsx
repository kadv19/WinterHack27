import { lazy, Suspense } from "react";
import type { MapMarker, MapRoute } from "./MapView";

const MapViewInner = lazy(() =>
  import("./MapView").then((mod) => ({ default: mod.MapView })),
);

export type { MapMarker, MapRoute };

function MapSkeleton({
  height = 260,
  className = "",
}: {
  height?: number;
  className?: string;
}) {
  return (
    <div
      className={`flex items-center justify-center overflow-hidden rounded-xl border border-sand-200 bg-sand-100 text-sm text-slate-600 ${className}`}
      style={{ height }}
      role="status"
      aria-live="polite"
    >
      Loading map...
    </div>
  );
}

/**
 * Code-split wrapper around MapView. maplibre-gl is the heaviest dependency in
 * the app, so the idle volunteer screen should not download or parse it.
 */
export function LazyMapView({
  markers,
  route,
  className = "",
  height = 260,
}: {
  markers: MapMarker[];
  route?: MapRoute;
  className?: string;
  height?: number;
}) {
  return (
    <Suspense fallback={<MapSkeleton height={height} className={className} />}>
      <MapViewInner markers={markers} route={route} className={className} height={height} />
    </Suspense>
  );
}
