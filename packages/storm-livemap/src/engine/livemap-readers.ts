import type {
  BlueMapApp,
  BlueMapMapObject,
  BlueMapMarkerObject,
  BlueMapMarkerSetObject,
  BlueMapPlayerMarker,
  CameraPose,
  ControlsSettings,
  MapSummary,
  MarkerItem,
  MarkerSetSummary,
  OnlinePlayer,
  RenderSettings,
  ViewMode,
} from "#src/engine/livemap-contract.ts";
import { resolvePlayerName } from "#src/engine/player-name.ts";

const INTERNAL_MARKER_SETS = new Set(["bm-popup-set"]);

export const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  sunlight: 1,
  superSampling: 1,
  hiresDistance: 150,
  lowresDistance: 2500,
  chunkBorders: false,
  pauseTileLoading: false,
};

export const DEFAULT_CONTROLS_SETTINGS: ControlsSettings = {
  mouseSensitivity: 1,
  invertMouse: false,
  screenshotToClipboard: true,
};

export function supportsWebGl2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const ctx =
      canvas.getContext("webgl2") ?? canvas.getContext("experimental-webgl");
    return ctx !== null;
  } catch {
    return false;
  }
}

export function extractAlertDetail(event: Event): {
  readonly message: string;
  readonly level: "info" | "warning" | "error";
} | null {
  if (
    !("detail" in event) ||
    typeof event.detail !== "object" ||
    event.detail === null
  ) {
    return null;
  }
  const detail = event.detail;
  if (!("message" in detail) || typeof detail.message !== "string") {
    return null;
  }
  // BlueMap announces each save; settings save on every change, so stay quiet.
  if (detail.message === "Settings saved!") {
    return null;
  }
  const rawLevel =
    "level" in detail && typeof detail.level === "string"
      ? detail.level
      : "info";
  const level =
    rawLevel === "warning" || rawLevel === "error" ? rawLevel : "info";
  return { message: detail.message, level };
}

export function readMapId(
  map: BlueMapMapObject | null | undefined,
): string | null {
  return map === undefined || map === null
    ? null
    : (map.data?.id ?? map.id ?? null);
}

function readMapViewFlags(
  data: BlueMapMapObject["data"],
): Pick<MapSummary, "perspectiveView" | "flatView" | "freeFlightView"> {
  return {
    perspectiveView: data?.perspectiveView ?? true,
    flatView: data?.flatView ?? true,
    freeFlightView: data?.freeFlightView ?? true,
  };
}

function readMapSummary(map: BlueMapMapObject, index: number): MapSummary {
  const data = map.data;
  const id = data?.id ?? map.id ?? `world-${String(index)}`;
  const name = data?.name ?? map.name ?? id;
  return {
    id,
    name,
    sorting: data?.sorting ?? index,
    startPos: {
      x: data?.startPos?.x ?? 0,
      y: 65,
      z: data?.startPos?.z ?? 0,
    },
    ...readMapViewFlags(data),
  };
}

function readSunlightSetting(app: BlueMapApp, fallback: number): number {
  const viewerData = app.mapViewer?.data;
  return (
    viewerData?.uniforms?.sunlightStrength?.value ??
    viewerData?.uniformValues?.sunlightStrength?.value ??
    fallback
  );
}

export function readRenderSettings(
  app: BlueMapApp,
  previous: RenderSettings,
): RenderSettings {
  const viewer = app.mapViewer;
  const viewerData = viewer?.data;
  return {
    ...previous,
    sunlight: readSunlightSetting(app, previous.sunlight),
    superSampling:
      viewer?.superSampling ??
      viewerData?.superSampling ??
      previous.superSampling,
    hiresDistance:
      viewerData?.loadedHiresViewDistance ?? previous.hiresDistance,
    lowresDistance:
      viewerData?.loadedLowresViewDistance ?? previous.lowresDistance,
    chunkBorders:
      viewerData?.uniforms?.chunkBorders?.value ?? previous.chunkBorders,
    pauseTileLoading:
      app.appState?.controls?.pauseTileLoading ?? previous.pauseTileLoading,
  };
}

export function readMaps(app: BlueMapApp): readonly MapSummary[] {
  if (app.maps !== undefined && app.maps.length > 0) {
    return app.maps.map((map, index) => readMapSummary(map, index));
  }
  if (app.mapsMap !== undefined && app.mapsMap.size > 0) {
    return [...app.mapsMap.values()].map((map, index) =>
      readMapSummary(map, index),
    );
  }
  if (app.appState?.maps !== undefined && app.appState.maps.length > 0) {
    return app.appState.maps.map((entry, index) => ({
      id: entry.id,
      name: entry.name,
      sorting: entry.sorting ?? index,
      startPos: { x: 0, y: 65, z: 0 },
      perspectiveView: true,
      flatView: true,
      freeFlightView: true,
    }));
  }
  return [];
}

export function readPlayerMarkersMap(
  app: BlueMapApp,
): Map<string, BlueMapPlayerMarker> | undefined {
  return (
    app.mapViewer?.markers?.markerSets?.get("bm-players")?.markers ??
    app.playerMarkerManager?.getPlayerMarkerSet?.(false)?.markers ??
    app.playerMarkerManager?.markers ??
    app.playerMarkerManager?.markerSet?.markers
  );
}

function readMarkerPosition(position: BlueMapPlayerMarker["position"]) {
  return {
    x: position?.x ?? 0,
    y: position?.y ?? 64,
    z: position?.z ?? 0,
  };
}

function readOnlinePlayer(
  key: string,
  marker: BlueMapPlayerMarker,
  activeMapId: string | null,
  mapSegment: string,
): OnlinePlayer {
  const data = marker.data;
  const uuid = data?.playerUuid ?? marker.playerUuid ?? marker.id ?? key;
  const name = resolvePlayerName([data?.name, marker.name, marker.label], uuid);
  const foreign = data?.foreign ?? marker.foreign ?? false;
  const defaultHead = `./maps/${encodeURIComponent(mapSegment)}/assets/playerheads/${encodeURIComponent(uuid)}.png`;
  return {
    uuid,
    name,
    foreign,
    mapId: foreign ? null : activeMapId,
    position: readMarkerPosition(marker.position),
    headUrl: data?.playerHead ?? defaultHead,
  };
}

export function findPlayerMarkerByUuid(
  app: BlueMapApp,
  uuid: string,
): BlueMapPlayerMarker | undefined {
  const markers = readPlayerMarkersMap(app);
  if (markers === undefined) {
    return undefined;
  }
  const direct = markers.get(uuid) ?? markers.get(`bm-player-${uuid}`);
  if (direct !== undefined) {
    return direct;
  }
  const target = uuid.toLowerCase();
  for (const marker of markers.values()) {
    const candidate =
      marker.data?.playerUuid ?? marker.playerUuid ?? marker.id ?? "";
    if (candidate.toLowerCase() === target) {
      return marker;
    }
  }
  return undefined;
}

export function readPlayers(
  app: BlueMapApp,
  activeMapId: string | null,
): readonly OnlinePlayer[] {
  const markers = readPlayerMarkersMap(app);
  if (markers === undefined) {
    return [];
  }
  const mapSegment = activeMapId ?? "world";
  const result: OnlinePlayer[] = [];
  for (const [key, marker] of markers.entries()) {
    result.push(readOnlinePlayer(key, marker, activeMapId, mapSegment));
  }
  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

export function readFollowedPlayer(app: BlueMapApp): {
  readonly uuid: string | null;
  readonly name: string | null;
} {
  const followed =
    app.mapViewer?.controlsManager?.controls?.data?.followingPlayer ??
    app.mapControls?.followingPlayerMarker ??
    null;
  if (followed === null) {
    return { uuid: null, name: null };
  }
  const data = followed.data;
  const uuid = data?.playerUuid ?? followed.playerUuid ?? followed.id ?? null;
  return {
    uuid,
    name: resolvePlayerName([data?.name, followed.name, followed.label], uuid),
  };
}

function readMarkerItem(
  setId: string,
  key: string,
  marker: BlueMapMarkerObject,
): MarkerItem {
  const data = marker.data;
  const id = data?.id ?? marker.id ?? marker.markerId ?? key;
  const label = data?.label ?? marker.label ?? id;
  const detail = data?.detail ?? marker.detail;
  return {
    id,
    setId,
    label,
    ...(detail === undefined ? {} : { detail }),
    position: {
      x: marker.position?.x ?? 0,
      y: marker.position?.y ?? 64,
      z: marker.position?.z ?? 0,
    },
    listed: data?.listed ?? marker.listed ?? true,
  };
}

function collectMarkerItems(
  setId: string,
  markerSet: BlueMapMarkerSetObject,
): MarkerItem[] {
  const items: MarkerItem[] = [];
  if (markerSet.markers !== undefined) {
    for (const [key, marker] of markerSet.markers.entries()) {
      items.push(readMarkerItem(setId, key, marker));
    }
  }
  if (markerSet.markerSets !== undefined) {
    for (const nested of markerSet.markerSets.values()) {
      items.push(...collectMarkerItems(setId, nested));
    }
  }
  return items;
}

function resolveMarkerSetLabel(
  id: string,
  set: BlueMapMarkerSetObject,
): string {
  const rawLabel = set.data?.label ?? set.label;
  if (rawLabel === undefined || rawLabel === "" || rawLabel === "bm-players") {
    return id === "bm-players" ? "Online Players" : id;
  }
  return rawLabel;
}

export function readMarkerSets(app: BlueMapApp): readonly MarkerSetSummary[] {
  const setsMap = app.mapViewer?.markers?.markerSets;
  if (setsMap === undefined) {
    return [];
  }
  const sets: MarkerSetSummary[] = [];
  for (const [key, set] of setsMap.entries()) {
    const id = set.data?.id ?? set.id ?? set.markerSetId ?? key;
    if (INTERNAL_MARKER_SETS.has(id)) {
      continue;
    }
    const items = collectMarkerItems(id, set);
    sets.push({
      id,
      label: resolveMarkerSetLabel(id, set),
      visible: set.data?.visible ?? set.visible,
      toggleable: set.data?.toggleable ?? set.toggleable ?? true,
      count: items.length,
      markers: items,
    });
  }
  return sets;
}

export function readViewMode(app: BlueMapApp): ViewMode {
  const raw = app.appState?.controls?.state;
  if (raw === "flat") {
    return "flat";
  }
  if (raw === "free") {
    return "free";
  }
  return "perspective";
}

const DEFAULT_CAMERA_POSE: CameraPose = {
  x: 0,
  y: 65,
  z: 0,
  distance: 350,
  rotation: 0,
  angle: 0.5,
  tilt: 0,
};

function readRoundedPosition(position: BlueMapPlayerMarker["position"]) {
  return {
    x: Math.round(position?.x ?? DEFAULT_CAMERA_POSE.x),
    y: Math.round(position?.y ?? DEFAULT_CAMERA_POSE.y),
    z: Math.round(position?.z ?? DEFAULT_CAMERA_POSE.z),
  };
}

export function readCameraPose(app: BlueMapApp | null): CameraPose {
  if (app === null) {
    return DEFAULT_CAMERA_POSE;
  }
  const controls = app.mapViewer?.controlsManager ?? app.mapControls;
  const pos = controls?.position ?? app.mapViewer?.camera?.position;
  return {
    ...readRoundedPosition(pos),
    distance: controls?.distance ?? DEFAULT_CAMERA_POSE.distance,
    rotation: controls?.rotation ?? DEFAULT_CAMERA_POSE.rotation,
    angle: controls?.angle ?? DEFAULT_CAMERA_POSE.angle,
    tilt: controls?.tilt ?? DEFAULT_CAMERA_POSE.tilt,
  };
}
