import { useEffect, useRef } from "react";
import maplibregl, { type LngLatLike, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

export type MapMarkerKind = "point" | "shelter" | "hub" | "driver";

export interface MapMarker {
  id: string;
  kind: MapMarkerKind;
  lat: number;
  lng: number;
  label: string;
  /** Optional override for marker color (used for stock/need color coding). */
  color?: string;
  /** Optional short badge shown in popup/tooltip. */
  badge?: string;
}

export interface MapRoute {
  coordinates: [number, number][]; // [lng, lat]
}

const DEFAULT_STYLE = "https://demotiles.maplibre.org/style.json";

const KIND_COLORS: Record<MapMarkerKind, string> = {
  point: "#1f5f8b",
  shelter: "#e35a19",
  hub: "#7c3aed",
  driver: "#0f766e",
};

function markerEl(kind: MapMarkerKind, label: string, color?: string): HTMLDivElement {
  const el = document.createElement("div");
  el.style.width = "28px";
  el.style.height = "28px";
  el.style.borderRadius = kind === "driver" ? "999px" : "8px";
  el.style.background = color ?? KIND_COLORS[kind];
  el.style.border = "2px solid white";
  el.style.boxShadow = "0 2px 8px rgba(0,0,0,0.25)";
  el.style.display = "flex";
  el.style.alignItems = "center";
  el.style.justifyContent = "center";
  el.style.color = "white";
  el.style.fontSize = "11px";
  el.style.fontWeight = "700";
  el.title = label;
  el.textContent = kind === "point" ? "P" : kind === "shelter" ? "S" : kind === "hub" ? "H" : "V";
  return el;
}

export function MapView({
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const style = (import.meta.env.VITE_MAP_STYLE_URL || DEFAULT_STYLE) as string | StyleSpecification;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style,
      center: [77.5946, 12.9716],
      zoom: 11,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    mapRef.current = map;

    const resize = () => map.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      for (const m of markers) {
        const popupText = m.badge ? `${m.label} — ${m.badge}` : m.label;
        const marker = new maplibregl.Marker({ element: markerEl(m.kind, popupText, m.color) })
          .setLngLat([m.lng, m.lat] as LngLatLike)
          .setPopup(new maplibregl.Popup({ offset: 16, closeButton: false }).setText(popupText))
          .addTo(map);
        markersRef.current.push(marker);
      }

      const sourceId = "route-line";
      const layerId = "route-line-layer";
      const hasRoute = route && route.coordinates.length >= 2;
      const geojson = {
        type: "Feature" as const,
        properties: {},
        geometry: {
          type: "LineString" as const,
          coordinates: hasRoute ? route!.coordinates : [],
        },
      };

      if (map.getSource(sourceId)) {
        (map.getSource(sourceId) as maplibregl.GeoJSONSource).setData(geojson);
      } else {
        map.addSource(sourceId, { type: "geojson", data: geojson });
        map.addLayer({
          id: layerId,
          type: "line",
          source: sourceId,
          paint: {
            "line-color": "#e35a19",
            "line-width": 4,
            "line-opacity": 0.8,
          },
        });
      }
      // toggle visibility
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", hasRoute ? "visible" : "none");
      }

      const bounds = new maplibregl.LngLatBounds();
      let hasBounds = false;
      for (const m of markers) {
        bounds.extend([m.lng, m.lat]);
        hasBounds = true;
      }
      for (const c of route?.coordinates ?? []) {
        bounds.extend(c as [number, number]);
        hasBounds = true;
      }
      if (hasBounds) {
        if (markers.length === 1 && !route?.coordinates.length) {
          const only = markers[0]!;
          map.easeTo({ center: [only.lng, only.lat], zoom: 13, duration: 0 });
        } else {
          map.fitBounds(bounds, { padding: 36, maxZoom: 14, duration: 0 });
        }
      }
    };

    if (map.loaded()) apply();
    else map.once("load", apply);
  }, [markers, route]);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-sand-200 bg-sand-100 ${className}`}
      style={{ height }}
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
