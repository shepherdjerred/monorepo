// A stand-in for `window.bluemap`, limited to what BlueMap 5.31 really exposes.
import { vi } from "vitest";
import type {
  BlueMapApp,
  BlueMapMarkerObject,
  BlueMapMarkerSetObject,
  BlueMapPlayerMarker,
  BlueMapVector3,
} from "#src/engine/livemap-contract.ts";

type CameraManager = {
  readonly position: BlueMapVector3;
  distance: number;
  rotation: number;
  angle: number;
  tilt: number;
};

/**
 * Mirrors BlueMap 5.31 `MapControls`: follow state lives on `this.data`, the
 * follow methods are prototype methods (so a detached call throws), and each
 * frame `update()` copies the followed player's position into the camera.
 */
export class FakeMapControls {
  readonly data: { followingPlayer: BlueMapPlayerMarker | null };
  manager: CameraManager | null = null;

  constructor(initialFollowing: BlueMapPlayerMarker | null) {
    this.data = { followingPlayer: initialFollowing };
  }

  followPlayerMarker(marker: BlueMapPlayerMarker): void {
    // BlueMap unwraps a PlayerMarker to its reactive `data`, which carries the
    // live position.
    this.data.followingPlayer =
      marker.position === undefined
        ? { ...marker.data }
        : { ...marker.data, position: marker.position };
  }

  stopFollowingPlayerMarker(): void {
    this.data.followingPlayer = null;
  }

  update(): void {
    const followed = this.data.followingPlayer?.position;
    if (followed !== undefined && this.manager !== null) {
      this.manager.position.x = followed.x;
      this.manager.position.y = followed.y;
      this.manager.position.z = followed.z;
    }
  }
}

export function buildBlueMap531App(): {
  readonly app: BlueMapApp;
  readonly controls: FakeMapControls;
  readonly aliceMarker: BlueMapPlayerMarker & { position: BlueMapVector3 };
  readonly saveStateSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly switchMapSpy: ReturnType<typeof vi.fn>;
  readonly updateAddressSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly updateAreaSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly saveSettingsSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly updateControlsSpy: ReturnType<typeof vi.fn<() => void>>;
} {
  const saveStateSpy = vi.fn<() => void>();
  const switchMapSpy = vi.fn<
    (mapId: string, resetCamera?: boolean) => Promise<void>
  >(async () => {
    await Promise.resolve();
  });
  const updateAddressSpy = vi.fn<() => void>();
  const updateAreaSpy = vi.fn<() => void>();

  const aliceMarker: BlueMapPlayerMarker & { position: BlueMapVector3 } = {
    data: {
      playerUuid: "uuid-alice",
      name: "Alice",
      foreign: false,
      playerHead: "./maps/world/assets/playerheads/uuid-alice.png",
    },
    position: { x: 68, y: 69, z: 66 },
  };

  const bobMarker: BlueMapPlayerMarker = {
    data: {
      playerUuid: "uuid-bob",
      name: "Bob",
      foreign: true,
    },
    position: { x: 210, y: 68, z: -140 },
  };

  const playersSet: BlueMapMarkerSetObject = {
    data: {
      id: "bm-players",
      label: "bm-players",
      toggleable: true,
      visible: true,
      saveState: saveStateSpy,
    },
    visible: true,
    markers: new Map<string, BlueMapMarkerObject>([
      ["bm-player-uuid-alice", aliceMarker],
      ["bm-player-uuid-bob", bobMarker],
    ]),
  };

  const townsSet: BlueMapMarkerSetObject = {
    data: {
      id: "towns",
      label: "Towns",
      toggleable: true,
      visible: true,
      saveState: saveStateSpy,
    },
    visible: true,
    markers: new Map<string, BlueMapMarkerObject>([
      [
        "town-spawn",
        {
          data: {
            id: "town-spawn",
            label: "Spawn",
            detail: "Historic spawn",
            listed: true,
          },
          position: { x: 68, y: 69, z: 66 },
        },
      ],
    ]),
  };

  const popupSet: BlueMapMarkerSetObject = {
    data: { id: "bm-popup-set", label: "Popup" },
    visible: true,
    markers: new Map(),
  };

  const controls = new FakeMapControls(aliceMarker);
  const controlsManager = {
    position: { x: 101.4, y: 72.2, z: -44.8 },
    distance: 240,
    rotation: 0.75,
    angle: 0.6,
    tilt: 0.1,
    controls,
  };
  controls.manager = controlsManager;

  // The reactive state BlueMapApp keeps, with the values a returning viewer
  // saved earlier.
  const appState = {
    controls: {
      state: "perspective",
      mouseSensitivity: 1.6,
      invertMouse: true,
      pauseTileLoading: false,
      showZoomButtons: true,
    },
    screenshot: { clipboard: true },
  };
  const updateControlsSpy = vi.fn<() => void>();
  const saveSettingsSpy = vi.fn<() => void>();

  const app: BlueMapApp = {
    settings: { version: "5.31" },
    appState,
    updateControlsSettings: updateControlsSpy,
    setScreenshotClipboard: (clipboard) => {
      appState.screenshot.clipboard = clipboard;
    },
    saveUserSettings: saveSettingsSpy,
    setChunkBorders: (enabled) => {
      const uniform = app.mapViewer?.data?.uniforms?.chunkBorders;
      if (uniform !== undefined) {
        uniform.value = enabled;
      }
    },
    maps: [
      { data: { id: "world", name: "2015 Map (/spawn)", sorting: 1 } },
      { data: { id: "frontier", name: "2026 Map", sorting: 2 } },
    ],
    mapViewer: {
      map: { data: { id: "world", name: "2015 Map (/spawn)" } },
      superSampling: 1.5,
      controlsManager,
      data: {
        uniforms: {
          sunlightStrength: { value: 0.65 },
          chunkBorders: { value: true },
        },
        loadedHiresViewDistance: 200,
        loadedLowresViewDistance: 3000,
      },
      markers: {
        markerSets: new Map([
          ["bm-players", playersSet],
          ["towns", townsSet],
          ["bm-popup-set", popupSet],
        ]),
      },
      redraw: vi.fn<() => void>(),
      updateLoadedMapArea: updateAreaSpy,
    },
    mapControls: controls,
    findPlayerMap: vi.fn(async () => {
      await Promise.resolve();
      return { data: { id: "frontier", name: "2026 Map" } };
    }),
    switchMap: switchMapSpy,
    updatePageAddress: updateAddressSpy,
  };

  return {
    app,
    controls,
    aliceMarker,
    saveStateSpy,
    switchMapSpy,
    updateAddressSpy,
    updateAreaSpy,
    saveSettingsSpy,
    updateControlsSpy,
  };
}
