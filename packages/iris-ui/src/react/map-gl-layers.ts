import type * as MapLibreNs from "maplibre-gl";
import {
  DEFAULT_FALLBACK_HEX,
  DEFAULT_SERIES_TOKENS,
} from "#src/react/chart-format.ts";
import {
  collectGeoJsonPoints,
  toMapLibreGeoJson,
} from "#src/react/map-geojson.ts";
import {
  buildAppleMapsUrl,
  type MapMarkerSpec,
  type MapSpec,
} from "#src/react/map-schema.ts";
import { resolveChartColor } from "#src/react/viz-colors.ts";

export type MapLibreModule = typeof MapLibreNs;

export type GlMarkerEntry = {
  readonly marker: MapLibreNs.Marker;
  readonly lngLat: readonly [number, number];
};

const EARTH_RADIUS_M = 6_378_137;
const OVERLAY_PREFIX = "iris-overlay-";

function resolveMapAccentColor(
  rawColor: string | undefined,
  index: number,
  container: HTMLElement,
): string {
  const token =
    rawColor !== undefined && rawColor !== ""
      ? rawColor
      : (DEFAULT_SERIES_TOKENS[index % DEFAULT_SERIES_TOKENS.length] ??
        "accent");
  const fallback =
    DEFAULT_FALLBACK_HEX[index % DEFAULT_FALLBACK_HEX.length] ?? "#a64b2a";
  return resolveChartColor(token, container, fallback);
}

function buildPopupElement(marker: MapMarkerSpec): HTMLDivElement {
  const root = document.createElement("div");
  root.className = "iris-map-popup";

  const title = document.createElement("strong");
  title.className = "iris-map-popup-title";
  title.textContent = marker.label;
  root.append(title);

  if (marker.description !== undefined && marker.description !== "") {
    const desc = document.createElement("p");
    desc.className = "iris-map-popup-desc";
    desc.textContent = marker.description;
    root.append(desc);
  }

  const coords = document.createElement("div");
  coords.className = "iris-map-popup-coords";
  coords.textContent = `${marker.lat.toFixed(4)}, ${marker.lng.toFixed(4)}`;
  root.append(coords);

  const link = document.createElement("a");
  link.className = "iris-map-popup-link";
  link.href = buildAppleMapsUrl(marker.lat, marker.lng, marker.label);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Open in Apple Maps";
  root.append(link);

  return root;
}

function buildPinElement(
  marker: MapMarkerSpec,
  color: string,
  index: number,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "iris-map-pin-btn";
  btn.setAttribute("aria-label", marker.label);
  const badge = document.createElement("span");
  badge.className = "iris-map-pin";
  badge.style.setProperty("--iris-pin-color", color);
  badge.textContent = marker.badge ?? String(index + 1);
  btn.append(badge);
  return btn;
}

function buildCircleRing(
  lat: number,
  lng: number,
  radiusMeters: number,
  steps = 64,
): [number, number][] {
  const latRad = (lat * Math.PI) / 180;
  const dLat = (radiusMeters / EARTH_RADIUS_M) * (180 / Math.PI);
  const dLng = dLat / Math.max(0.05, Math.cos(latRad));
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    ring.push([lng + Math.cos(theta) * dLng, lat + Math.sin(theta) * dLat]);
  }
  return ring;
}

export function collectSpecLngLats(spec: MapSpec): readonly [number, number][] {
  const pts: [number, number][] = [];
  for (const m of spec.markers ?? []) pts.push([m.lng, m.lat]);
  for (const r of spec.routes ?? []) {
    for (const [lat, lng] of r.points) pts.push([lng, lat]);
  }
  for (const c of spec.circles ?? []) {
    const ring = buildCircleRing(c.lat, c.lng, c.radiusMeters, 8);
    for (const pt of ring) pts.push(pt);
  }
  for (const poly of spec.polygons ?? []) {
    for (const [lat, lng] of poly.points) pts.push([lng, lat]);
  }
  if (spec.geojson !== undefined) {
    collectGeoJsonPoints(spec.geojson, pts);
  }
  return pts;
}

function addRouteAndShapeOverlays(
  map: MapLibreNs.Map,
  container: HTMLElement,
  spec: MapSpec,
): void {
  for (const [idx, circle] of (spec.circles ?? []).entries()) {
    const color = resolveMapAccentColor(circle.color, idx, container);
    const id = `${OVERLAY_PREFIX}circle-${String(idx)}`;
    map.addSource(id, {
      type: "geojson",
      data: {
        type: "Feature",
        properties: { label: circle.label ?? "" },
        geometry: {
          type: "Polygon",
          coordinates: [
            buildCircleRing(circle.lat, circle.lng, circle.radiusMeters),
          ],
        },
      },
    });
    map.addLayer({
      id: `${id}-fill`,
      type: "fill",
      source: id,
      paint: { "fill-color": color, "fill-opacity": 0.14 },
    });
    map.addLayer({
      id: `${id}-line`,
      type: "line",
      source: id,
      paint: { "line-color": color, "line-width": 1.6 },
    });
  }

  for (const [idx, poly] of (spec.polygons ?? []).entries()) {
    const color = resolveMapAccentColor(poly.color, idx, container);
    const id = `${OVERLAY_PREFIX}poly-${String(idx)}`;
    const ring = poly.points.map(([lat, lng]): [number, number] => [lng, lat]);
    const first = ring[0];
    if (first !== undefined) ring.push(first);
    map.addSource(id, {
      type: "geojson",
      data: {
        type: "Feature",
        properties: { label: poly.label ?? "" },
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    });
    map.addLayer({
      id: `${id}-fill`,
      type: "fill",
      source: id,
      paint: { "fill-color": color, "fill-opacity": 0.16 },
    });
    map.addLayer({
      id: `${id}-line`,
      type: "line",
      source: id,
      paint: { "line-color": color, "line-width": 2 },
    });
  }

  for (const [idx, route] of (spec.routes ?? []).entries()) {
    const color = resolveMapAccentColor(route.color, idx, container);
    const id = `${OVERLAY_PREFIX}route-${String(idx)}`;
    map.addSource(id, {
      type: "geojson",
      data: {
        type: "Feature",
        properties: { label: route.label ?? "" },
        geometry: {
          type: "LineString",
          coordinates: route.points.map(([lat, lng]) => [lng, lat]),
        },
      },
    });
    map.addLayer({
      id: `${id}-line`,
      type: "line",
      source: id,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": color,
        "line-width": 3,
        "line-opacity": 0.9,
        ...(route.dashed === true ? { "line-dasharray": [2.2, 2] } : {}),
      },
    });
  }

  if (spec.geojson !== undefined) {
    const color = resolveMapAccentColor(undefined, 0, container);
    const id = `${OVERLAY_PREFIX}geojson`;
    const geojsonData = toMapLibreGeoJson(spec.geojson);
    if (geojsonData !== null) {
      map.addSource(id, {
        type: "geojson",
        data: geojsonData,
      });
      map.addLayer({
        id: `${id}-fill`,
        type: "fill",
        source: id,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": color, "fill-opacity": 0.16 },
      });
      map.addLayer({
        id: `${id}-line`,
        type: "line",
        source: id,
        paint: { "line-color": color, "line-width": 2.2 },
      });
      map.addLayer({
        id: `${id}-pts`,
        type: "circle",
        source: id,
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 6,
          "circle-color": color,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
        },
      });
    }
  }
}

export function populateMapLibreOverlays(
  maplibregl: MapLibreModule,
  map: MapLibreNs.Map,
  container: HTMLElement,
  spec: MapSpec,
): GlMarkerEntry[] {
  addRouteAndShapeOverlays(map, container, spec);

  const entries: GlMarkerEntry[] = [];
  for (const [idx, markerSpec] of (spec.markers ?? []).entries()) {
    const color = resolveMapAccentColor(markerSpec.color, idx, container);
    const popup = new maplibregl.Popup({
      offset: 18,
      maxWidth: "240px",
      closeButton: true,
    }).setDOMContent(buildPopupElement(markerSpec));

    const marker = new maplibregl.Marker({
      element: buildPinElement(markerSpec, color, idx),
    })
      .setLngLat([markerSpec.lng, markerSpec.lat])
      .setPopup(popup)
      .addTo(map);
    entries.push({ marker, lngLat: [markerSpec.lng, markerSpec.lat] });
  }
  return entries;
}

export function fitMapLibreToSpec(
  maplibregl: MapLibreModule,
  map: MapLibreNs.Map,
  spec: MapSpec,
): void {
  if (spec.center !== undefined) {
    map.jumpTo({
      center: [spec.center[1], spec.center[0]],
      zoom: spec.zoom ?? 12,
    });
    return;
  }
  const pts = collectSpecLngLats(spec);
  if (pts.length === 0) {
    map.jumpTo({ center: [-122.3321, 47.6062], zoom: spec.zoom ?? 11 });
    return;
  }
  if (pts.length === 1) {
    const only = pts[0];
    if (only !== undefined) {
      map.jumpTo({ center: only, zoom: spec.zoom ?? 14 });
    }
    return;
  }
  const bounds = new maplibregl.LngLatBounds();
  for (const pt of pts) bounds.extend(pt);
  map.fitBounds(bounds, {
    padding: 46,
    maxZoom: spec.zoom ?? 15,
    duration: 0,
  });
}
