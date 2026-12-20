import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import maplibregl, { type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";

export type MapMarkerKind = "point" | "shelter" | "hub" | "driver";
export type MapTheme = "light" | "dark";

export interface MapMarker {
  id: string;
  kind: MapMarkerKind;
  lat: number;
  lng: number;
  label: string;
  /** Optional override for marker color (used for stock/need color coding). */
  color?: string;
  /** Optional short text shown in the popup. */
  badge?: string;
  /** 0..1. Shelters grow with unmet need so the biggest need reads first. */
  weight?: number;
}

/** Legacy single route (kept so existing pages keep working). */
export interface MapRoute {
  coordinates: [number, number][]; // [lng, lat]
}

export interface MapRouteLine {
  id: string;
  coordinates: [number, number][]; // [lng, lat]
  color?: string;
  /** Straight-line estimate: drawn dashed. */
  approximate?: boolean;
  /** The route the user is on: thicker, with a moving flow. */
  highlight?: boolean;
}

export interface MapViewProps {
  markers: MapMarker[];
  /** Legacy single route. */
  route?: MapRoute;
  /** Any number of routes. */
  routes?: MapRouteLine[];
  theme?: MapTheme;
  className?: string;
  height?: number | string;
  showLegend?: boolean;
  /** Always show name chips under markers. Default: only when there are 8 or fewer. */
  showLabels?: boolean;
  fitPadding?: number;
  /** Marker id to emphasise. */
  focusId?: string | null;
  onMarkerClick?: (id: string) => void;
  /** Draw each new route in over about 0.8 s. Default true. */
  animateRoutes?: boolean;
  /** Override the map style (used by tests and offline demos). */
  styleOverride?: string | StyleSpecification;
}

const CARTO_LIGHT = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const CARTO_DARK = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const DEFAULT_CENTER: [number, number] = [77.5946, 12.9716];

const KIND_COLORS: Record<MapMarkerKind, string> = {
  point: "#1f5f8b",
  shelter: "#e35a19",
  hub: "#0f8f83",
  driver: "#2563eb",
};

const KIND_LABELS: Record<MapMarkerKind, string> = {
  point: "Collection point",
  shelter: "Shelter",
  hub: "Hub",
  driver: "Driver",
};

const KIND_ICONS: Record<MapMarkerKind, string> = {
  point:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21V7l6-3 6 3 6-3v14l-6 3-6-3-6 3z"/><path d="M9 4v14M15 7v14"/></svg>',
  shelter:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5h4v5"/></svg>',
  hub:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5 12 4l9 5.5v5L12 20l-9-5.5v-5z"/><path d="m3 9.5 9 5.5 9-5.5M12 15v5"/></svg>',
  driver:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17h14M7 17l1.6-6h6.8l1.6 6"/><circle cx="8" cy="17" r="1.6"/><circle cx="16" cy="17" r="1.6"/></svg>',
};

type LngLatPair = [number, number];

interface FlowEntry {
  marker: maplibregl.Marker;
  raf: number;
  signature: string;
  cancelled: boolean;
}

function envStyle(name: string): string | undefined {
  const v = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[name];
  return v && v.trim() ? v.trim() : undefined;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function sourceId(id: string): string {
  return `br-route-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function lineFeature(coords: LngLatPair[]) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates: coords },
  };
}

function createMarkerElement(
  m: MapMarker,
  opts: { showLabel: boolean; focused: boolean },
): HTMLDivElement {
  const el = document.createElement("div");
  el.className = `br-marker br-marker--${m.kind}${opts.focused ? " br-marker--focus" : ""}`;
  el.style.setProperty("--c", m.color ?? KIND_COLORS[m.kind]);
  if (m.kind === "shelter" && typeof m.weight === "number") {
    const weight = Math.max(0, Math.min(1, m.weight));
    el.style.setProperty("--s", `${Math.round(34 + 16 * weight)}px`);
  }
  el.title = m.label;
  const pin = document.createElement("div");
  pin.className = "br-pin";
  pin.innerHTML = KIND_ICONS[m.kind];
  el.appendChild(pin);
  if (opts.showLabel) {
    const label = document.createElement("div");
    label.className = "br-label";
    label.textContent = m.label;
    el.appendChild(label);
  }
  return el;
}

function popupContent(m: MapMarker): HTMLElement {
  const wrap = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = m.label;
  wrap.appendChild(strong);
  if (m.badge) {
    const span = document.createElement("span");
    span.textContent = m.badge;
    wrap.appendChild(span);
  }
  return wrap;
}

/** Prefix of a line for the draw-in animation. */
function partialLine(coords: LngLatPair[], fraction: number): LngLatPair[] {
  if (fraction >= 1 || coords.length < 3) return coords;
  const count = Math.max(2, Math.ceil(coords.length * Math.max(0, fraction)));
  return coords.slice(0, count);
}

/** Point at a fraction of the line length (for the moving flow dot). */
function pointAtFraction(coords: LngLatPair[], fraction: number): LngLatPair | null {
  if (coords.length === 0) return null;
  if (coords.length === 1) return coords[0]!;
  const segs: number[] = [];
  let total = 0;
  for (let i = 1; i < coords.length; i += 1) {
    const a = coords[i - 1]!;
    const b = coords[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push(d);
    total += d;
  }
  if (total === 0) return coords[0]!;
  let target = Math.max(0, Math.min(1, fraction)) * total;
  for (let i = 0; i < segs.length; i += 1) {
    const d = segs[i]!;
    if (target <= d) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      const t = d === 0 ? 0 : target / d;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    target -= d;
  }
  return coords[coords.length - 1]!;
}

function flowSignature(coords: LngLatPair[]): string {
  const first = coords[0];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first?.[0]},${first?.[1]}:${last?.[0]},${last?.[1]}`;
}

function ensureRouteLayers(map: maplibregl.Map, line: MapRouteLine): void {
  const src = sourceId(line.id);
  if (!map.getSource(src)) {
    map.addSource(src, { type: "geojson", data: lineFeature(line.coordinates) });
  }
  const casing = `${src}-casing`;
  const main = `${src}-line`;
  const color = line.color ?? (line.highlight ? "#e35a19" : "#1f5f8b");
  const width = line.highlight ? 6 : 4;
  if (!map.getLayer(casing)) {
    map.addLayer({
      id: casing,
      type: "line",
      source: src,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": width + 4, "line-opacity": 0.9 },
    });
  }
  if (!map.getLayer(main)) {
    map.addLayer({
      id: main,
      type: "line",
      source: src,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": color,
        "line-width": width,
        "line-opacity": 0.95,
        ...(line.approximate ? { "line-dasharray": [2, 2] } : {}),
      },
    });
  } else {
    map.setPaintProperty(main, "line-color", color);
    map.setPaintProperty(main, "line-width", width);
  }
}

function removeRouteLayers(map: maplibregl.Map, id: string): void {
  const src = sourceId(id);
  for (const layer of [`${src}-line`, `${src}-casing`]) {
    if (map.getLayer(layer)) map.removeLayer(layer);
  }
  if (map.getSource(src)) map.removeSource(src);
}

export function MapView({
  markers,
  route,
  routes,
  theme = "light",
  className = "",
  height = 260,
  showLegend = false,
  showLabels,
  fitPadding = 48,
  focusId = null,
  onMarkerClick,
  animateRoutes = true,
  styleOverride,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const routeIdsRef = useRef<Set<string>>(new Set());
  const flowRef = useRef<Map<string, FlowEntry>>(new Map());
  const drawRafsRef = useRef<Set<number>>(new Set());
  const lastFitRef = useRef("");
  const onMarkerClickRef = useRef(onMarkerClick);
  onMarkerClickRef.current = onMarkerClick;

  const routeLines = useMemo<MapRouteLine[]>(() => {
    const lines: MapRouteLine[] = [...(routes ?? [])];
    if (route && route.coordinates.length >= 2) {
      lines.push({ id: "legacy-route", coordinates: route.coordinates });
    }
    return lines;
  }, [routes, route]);

  const dataRef = useRef({ markers, routeLines });
  dataRef.current = { markers, routeLines };

  const fitAll = useCallback(
    (animate: boolean) => {
      if (!map) return;
      const bounds = new maplibregl.LngLatBounds();
      let has = false;
      for (const m of dataRef.current.markers) {
        bounds.extend([m.lng, m.lat]);
        has = true;
      }
      for (const line of dataRef.current.routeLines) {
        for (const c of line.coordinates) {
          bounds.extend(c);
          has = true;
        }
      }
      if (!has) return;
      map.fitBounds(bounds, {
        padding: fitPadding,
        maxZoom: 14,
        duration: animate && !prefersReducedMotion() ? 600 : 0,
      });
    },
    [fitPadding, map],
  );

  // Create the map. Theme or style changes rebuild it; data is re-applied by the next effect.
  useEffect(() => {
    if (!containerRef.current) return;
    const style =
      styleOverride ??
      envStyle("VITE_MAP_STYLE_URL") ??
      (theme === "dark" ? CARTO_DARK : CARTO_LIGHT);
    const instance = new maplibregl.Map({
      container: containerRef.current,
      style: style as string | StyleSpecification,
      center: DEFAULT_CENTER,
      zoom: 11,
      attributionControl: false,
      dragRotate: false,
    });
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    instance.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    setMap(instance);

    return () => {
      for (const id of drawRafsRef.current) cancelAnimationFrame(id);
      drawRafsRef.current.clear();
      for (const entry of flowRef.current.values()) {
        entry.cancelled = true;
        cancelAnimationFrame(entry.raf);
        entry.marker.remove();
      }
      flowRef.current.clear();
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      routeIdsRef.current.clear();
      lastFitRef.current = "";
      setMap((current) => (current === instance ? null : current));
      instance.remove();
    };
  }, [theme, styleOverride]);

  useEffect(() => {
    if (!map) return;
    let cancelled = false;

    const schedule = (cb: FrameRequestCallback) => {
      const id = requestAnimationFrame((t) => {
        drawRafsRef.current.delete(id);
        cb(t);
      });
      drawRafsRef.current.add(id);
    };

    const animateDraw = (source: maplibregl.GeoJSONSource, coords: LngLatPair[]) => {
      const start = performance.now();
      const duration = 800;
      const step = (now: number) => {
        if (cancelled) return;
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        source.setData(lineFeature(partialLine(coords, eased)));
        if (t < 1) schedule(step);
      };
      schedule(step);
    };

    const startFlow = (line: MapRouteLine): FlowEntry => {
      const el = document.createElement("div");
      el.className = "br-flow-dot";
      el.style.setProperty("--c", line.color ?? "#e35a19");
      const marker = new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat(line.coordinates[0]!)
        .addTo(map);
      const entry: FlowEntry = {
        marker,
        raf: 0,
        signature: flowSignature(line.coordinates),
        cancelled: false,
      };
      const start = performance.now();
      const period = 8000;
      let lastPaint = 0;
      const step = (now: number) => {
        if (entry.cancelled) return;
        if (now - lastPaint > 40) {
          const pos = pointAtFraction(line.coordinates, ((now - start) % period) / period);
          if (pos) marker.setLngLat(pos);
          lastPaint = now;
        }
        entry.raf = requestAnimationFrame(step);
      };
      entry.raf = requestAnimationFrame(step);
      return entry;
    };

    const apply = () => {
      if (cancelled) return;
      for (const id of drawRafsRef.current) cancelAnimationFrame(id);
      drawRafsRef.current.clear();

      for (const marker of markersRef.current) marker.remove();
      markersRef.current = [];
      const labels = showLabels ?? markers.length <= 8;
      for (const m of markers) {
        const el = createMarkerElement(m, { showLabel: labels, focused: focusId === m.id });
        el.addEventListener("click", () => onMarkerClickRef.current?.(m.id));
        const marker = new maplibregl.Marker({ element: el, anchor: "center" })
          .setLngLat([m.lng, m.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 18, closeButton: false, className: "br-popup" }).setDOMContent(
              popupContent(m),
            ),
          )
          .addTo(map);
        markersRef.current.push(marker);
      }

      const desired = new Set(routeLines.filter((l) => l.coordinates.length >= 2).map((l) => l.id));
      for (const id of Array.from(routeIdsRef.current)) {
        if (desired.has(id)) continue;
        removeRouteLayers(map, id);
        routeIdsRef.current.delete(id);
      }

      const reduced = prefersReducedMotion();
      for (const line of routeLines) {
        if (line.coordinates.length < 2) continue;
        const isNew = !routeIdsRef.current.has(line.id);
        ensureRouteLayers(map, line);
        const source = map.getSource(sourceId(line.id)) as maplibregl.GeoJSONSource | undefined;
        if (!source) continue;
        if (isNew && animateRoutes && !reduced) animateDraw(source, line.coordinates);
        else source.setData(lineFeature(line.coordinates));
        routeIdsRef.current.add(line.id);

        const existingFlow = flowRef.current.get(line.id);
        const wantsFlow = !!line.highlight && !reduced;
        const sig = flowSignature(line.coordinates);
        if (existingFlow && (!wantsFlow || existingFlow.signature !== sig)) {
          existingFlow.cancelled = true;
          cancelAnimationFrame(existingFlow.raf);
          existingFlow.marker.remove();
          flowRef.current.delete(line.id);
        }
        if (wantsFlow && !flowRef.current.has(line.id)) {
          flowRef.current.set(line.id, startFlow(line));
        }
      }
      // Stop flow dots for routes that are gone entirely.
      for (const [id, entry] of Array.from(flowRef.current)) {
        if (desired.has(id)) continue;
        entry.cancelled = true;
        cancelAnimationFrame(entry.raf);
        entry.marker.remove();
        flowRef.current.delete(id);
      }

      const fitSig = `${markers.map((m) => m.id).sort().join(",")}|${routeLines
        .map((l) => l.id)
        .sort()
        .join(",")}`;
      if (lastFitRef.current !== fitSig) {
        lastFitRef.current = fitSig;
        fitAll(true);
      }
    };

    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);

    return () => {
      cancelled = true;
    };
  }, [animateRoutes, fitAll, focusId, map, markers, routeLines, showLabels]);

  const legendKinds = useMemo(() => {
    const order: MapMarkerKind[] = ["driver", "point", "shelter", "hub"];
    const present = new Set(markers.map((m) => m.kind));
    return order.filter((k) => present.has(k));
  }, [markers]);

  const routeLegend = useMemo(
    () => ({
      road: routeLines.some((l) => !l.approximate),
      straight: routeLines.some((l) => l.approximate),
    }),
    [routeLines],
  );

  const showLegendBlock =
    showLegend && (legendKinds.length > 0 || routeLegend.road || routeLegend.straight);

  return (
    <div className={`br-map ${theme === "dark" ? "br-map--dark" : ""} ${className}`} style={{ height }}>
      <div ref={containerRef} className="br-map__canvas" />
      <button
        type="button"
        className="br-fit"
        onClick={() => fitAll(true)}
        aria-label="Fit map to markers and routes"
        title="Fit to markers and routes"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />
          <circle cx="12" cy="12" r="2.4" />
        </svg>
      </button>
      {showLegendBlock && (
        <div className="br-legend" aria-hidden="true">
          {legendKinds.map((kind) => (
            <span key={kind} className="br-legend__item">
              <span
                className={`br-legend__swatch ${
                  kind === "driver" || kind === "shelter" ? "br-legend__swatch--round" : ""
                }`}
                style={{ "--c": KIND_COLORS[kind] } as CSSProperties}
              />
              {KIND_LABELS[kind]}
            </span>
          ))}
          {routeLegend.road && (
            <span className="br-legend__item">
              <span className="br-legend__line" style={{ "--c": "#e35a19" } as CSSProperties} />
              Road route
            </span>
          )}
          {routeLegend.straight && (
            <span className="br-legend__item">
              <span
                className="br-legend__line br-legend__line--dashed"
                style={{ "--c": "#e35a19" } as CSSProperties}
              />
              Estimate
            </span>
          )}
        </div>
      )}
    </div>
  );
}
