import { afterEach, describe, expect, test, vi } from "vitest";
import { BlueMapLiveMapEngine } from "#src/engine/bluemap-bridge.ts";
import type {
  BlueMapApp,
  BlueMapMapObject,
  BlueMapMarkerObject,
  BlueMapMarkerSetObject,
  BlueMapPlayerMarker,
  BlueMapVector3,
} from "#src/engine/bluemap-contract.ts";
import {
  DEFAULT_RENDER_SETTINGS,
  readCameraPose,
  readFollowedPlayer,
  readMapId,
  readMarkerSets,
  readPlayers,
  readRenderSettings,
} from "#src/engine/bluemap-readers.ts";

type CameraManager = {
  readonly position: BlueMapVector3;
  distance: number;
  rotation: number;
  angle: number;
  tilt: number;
};

/**
 * Mirrors BlueMap 5.29 `MapControls`: follow state lives on `this.data`, the
 * follow methods are prototype methods (so a detached call throws), and each
 * frame `update()` copies the followed player's position into the camera.
 */
class FakeMapControls {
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
    if (this.manager !== null && followed !== undefined) {
      this.manager.position.x = followed.x;
      this.manager.position.y = followed.y;
      this.manager.position.z = followed.z;
    }
  }
}

function buildBlueMap529App(): {
  readonly app: BlueMapApp;
  readonly controls: FakeMapControls;
  readonly aliceMarker: BlueMapPlayerMarker & { position: BlueMapVector3 };
  readonly saveStateSpy: ReturnType<typeof vi.fn>;
  readonly switchMapSpy: ReturnType<typeof vi.fn>;
  readonly updateAddressSpy: ReturnType<typeof vi.fn>;
  readonly updateAreaSpy: ReturnType<typeof vi.fn>;
} {
  const saveStateSpy = vi.fn();
  const switchMapSpy = vi.fn<
    (mapId: string, resetCamera?: boolean) => Promise<void>
  >(async () => {
    await Promise.resolve();
  });
  const updateAddressSpy = vi.fn();
  const updateAreaSpy = vi.fn();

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
            label: "Spawn Town",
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

  const app: BlueMapApp = {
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
      redraw: vi.fn(),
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
  };
}

afterEach(() => {
  globalThis.bluemap = undefined;
});

describe("BlueMap 5.29 runtime readers", () => {
  test("readMapId tolerates null and undefined initial mapViewer.map", () => {
    expect(readMapId(null)).toBeNull();
    expect(readMapId(undefined)).toBeNull();
    expect(readMapId({ data: { id: "frontier" } })).toBe("frontier");
  });

  test("reads players from bm-players marker set and nested marker.data", () => {
    const { app } = buildBlueMap529App();
    const players = readPlayers(app, "world");

    expect(players).toEqual([
      {
        uuid: "uuid-alice",
        name: "Alice",
        foreign: false,
        mapId: "world",
        position: { x: 68, y: 69, z: 66 },
        headUrl: "./maps/world/assets/playerheads/uuid-alice.png",
      },
      {
        uuid: "uuid-bob",
        name: "Bob",
        foreign: true,
        mapId: null,
        position: { x: 210, y: 68, z: -140 },
        headUrl: "./maps/world/assets/playerheads/uuid-bob.png",
      },
    ]);
  });

  test("reads marker sets & items from nested .data, keeps bm-players toggleable, filters bm-popup-set", () => {
    const { app } = buildBlueMap529App();
    const sets = readMarkerSets(app);

    expect(
      sets.map((s) => ({ id: s.id, label: s.label, count: s.count })),
    ).toEqual([
      { id: "bm-players", label: "Online Players", count: 2 },
      { id: "towns", label: "Towns", count: 1 },
    ]);
    expect(sets[1]?.markers[0]).toEqual({
      id: "town-spawn",
      setId: "towns",
      label: "Spawn Town",
      detail: "Historic spawn",
      position: { x: 68, y: 69, z: 66 },
      listed: true,
    });
  });

  test("reads camera pose, followed player, and render uniforms from controlsManager and mapViewer.data.uniforms", () => {
    const { app } = buildBlueMap529App();

    expect(readCameraPose(app)).toEqual({
      x: 101,
      y: 72,
      z: -45,
      distance: 240,
      rotation: 0.75,
      angle: 0.6,
      tilt: 0.1,
    });
    expect(readFollowedPlayer(app)).toEqual({
      uuid: "uuid-alice",
      name: "Alice",
    });
    expect(readRenderSettings(app, DEFAULT_RENDER_SETTINGS)).toEqual({
      sunlight: 0.65,
      superSampling: 1.5,
      hiresDistance: 200,
      lowresDistance: 3000,
      chunkBorders: true,
      pauseTileLoading: false,
    });
  });
});

describe("BlueMapLiveMapEngine BlueMap 5.29 integration", () => {
  test("refreshes snapshot on storm:bluemap-loaded even when app instance was already attached with map=null", () => {
    const { app } = buildBlueMap529App();
    const baseViewer = app.mapViewer;
    const loadedMap: BlueMapMapObject | null = baseViewer?.map ?? null;
    let currentMap: BlueMapMapObject | null = null;
    const loadingApp: BlueMapApp = {
      ...app,
      ...(baseViewer === undefined
        ? {}
        : {
            mapViewer: {
              ...baseViewer,
              get map(): BlueMapMapObject | null {
                return currentMap;
              },
            },
          }),
    };

    globalThis.bluemap = loadingApp;
    const engine = new BlueMapLiveMapEngine();
    expect(engine.getSnapshot().ready).toBe(true);

    // Mutate loaded map on the same app instance and fire storm:bluemap-loaded
    currentMap = loadedMap;
    globalThis.dispatchEvent(new Event("storm:bluemap-loaded"));
    expect(engine.getSnapshot().activeMapId).toBe("world");
    expect(engine.getSnapshot().players).toHaveLength(2);
    engine.dispose();
  });

  test("mutates controlsManager on flyTo/zoomBy/resetNorth, persists marker set saveState, and resolves BlueMapMapObject from findPlayerMap", async () => {
    const {
      app,
      controls,
      saveStateSpy,
      switchMapSpy,
      updateAddressSpy,
      updateAreaSpy,
    } = buildBlueMap529App();
    globalThis.bluemap = app;
    const engine = new BlueMapLiveMapEngine();
    expect(engine.getSnapshot().followingPlayerUuid).toBe("uuid-alice");

    await engine.flyTo(-120, 70, 185, 160);
    expect(controls.data.followingPlayer).toBeNull();
    expect(engine.getSnapshot().followingPlayerUuid).toBeNull();
    expect(app.mapViewer?.controlsManager?.position).toEqual({
      x: -120,
      y: 70,
      z: 185,
    });
    expect(app.mapViewer?.controlsManager?.distance).toBe(160);
    expect(updateAreaSpy).toHaveBeenCalled();
    expect(updateAddressSpy).toHaveBeenCalled();

    engine.toggleMarkerSet("towns", false);
    expect(saveStateSpy).toHaveBeenCalledTimes(1);

    engine.setSunlight(0.3);
    expect(app.mapViewer?.data?.uniforms?.sunlightStrength?.value).toBe(0.3);

    engine.setChunkBorders(false);
    expect(app.mapViewer?.data?.uniforms?.chunkBorders?.value).toBe(false);

    engine.setSuperSampling(2);
    expect(app.mapViewer?.superSampling).toBe(2);

    engine.setViewDistances(300, 4000);
    expect(app.mapViewer?.data?.loadedHiresViewDistance).toBe(300);
    expect(app.mapViewer?.data?.loadedLowresViewDistance).toBe(4000);

    // Following a foreign player by UUID resolves bm-player-<uuid> and switches to the BlueMapMapObject returned by findPlayerMap
    await expect(engine.followPlayer("uuid-bob")).resolves.toBe(true);
    expect(switchMapSpy).toHaveBeenCalledWith("frontier", false);
    expect(controls.data.followingPlayer?.playerUuid).toBe("uuid-bob");

    engine.dispose();
  });

  test("follows a player through the owning controls so the camera tracks them, and stopFollowing releases it", async () => {
    const { app, controls, aliceMarker } = buildBlueMap529App();
    controls.stopFollowingPlayerMarker();
    globalThis.bluemap = app;
    const engine = new BlueMapLiveMapEngine();
    expect(engine.getSnapshot().followingPlayerUuid).toBeNull();

    await expect(engine.followPlayer("uuid-alice")).resolves.toBe(true);
    expect(controls.data.followingPlayer?.playerUuid).toBe("uuid-alice");
    expect(engine.getSnapshot()).toMatchObject({
      followingPlayerUuid: "uuid-alice",
      followingPlayerName: "Alice",
    });

    // Alice walks; BlueMap's per-frame update moves the camera with her.
    aliceMarker.position.x = 90;
    aliceMarker.position.z = 120;
    controls.update();
    expect(readCameraPose(app)).toMatchObject({ x: 90, y: 69, z: 120 });

    engine.stopFollowing();
    expect(controls.data.followingPlayer).toBeNull();
    expect(engine.getSnapshot().followingPlayerUuid).toBeNull();

    aliceMarker.position.x = 10;
    controls.update();
    expect(readCameraPose(app).x).toBe(90);

    engine.dispose();
  });

  test("falls back to app.mapControls, still bound, when the controls manager exposes no follow controls", async () => {
    const { app, controls } = buildBlueMap529App();
    controls.stopFollowingPlayerMarker();
    const viewer = app.mapViewer;
    const managerWithoutControls = {
      ...viewer?.controlsManager,
      controls: null,
    };
    const fallbackApp: BlueMapApp = {
      ...app,
      ...(viewer === undefined
        ? {}
        : {
            mapViewer: { ...viewer, controlsManager: managerWithoutControls },
          }),
    };
    globalThis.bluemap = fallbackApp;
    const engine = new BlueMapLiveMapEngine();

    await expect(engine.followPlayer("uuid-alice")).resolves.toBe(true);
    expect(controls.data.followingPlayer?.playerUuid).toBe("uuid-alice");

    await engine.flyTo(0, 64, 0);
    expect(controls.data.followingPlayer).toBeNull();
    expect(managerWithoutControls.position).toMatchObject({
      x: 0,
      y: 64,
      z: 0,
    });

    engine.dispose();
  });
});
