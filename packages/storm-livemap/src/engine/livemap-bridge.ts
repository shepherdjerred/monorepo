import type {
  BlueMapApp,
  BlueMapInnerControls,
  CameraPose,
  ControlsSettings,
  EngineSnapshot,
  LiveMapEngine as LiveMapEngineContract,
  RenderSettings,
  ViewMode,
} from "#src/engine/livemap-contract.ts";
import {
  DEFAULT_CONTROLS_SETTINGS,
  DEFAULT_RENDER_SETTINGS,
  extractAlertDetail,
  findPlayerMarkerByUuid,
  readCameraPose,
  readFollowedPlayer,
  readMapId,
  readMaps,
  readMarkerSets,
  readPlayers,
  readRenderSettings,
  readViewMode,
} from "#src/engine/livemap-readers.ts";
import { EngineEmitter } from "#src/engine/engine-emitter.ts";

const PLAYER_POLL_INTERVAL_MS = 3000;

function getControlsTarget(app: BlueMapApp | null) {
  return app?.mapViewer?.controlsManager ?? app?.mapControls;
}

// BlueMap's MapControls and FreeFlightControls implement follow as prototype
// methods that read and write `this.data.followingPlayer`, so they must be
// called on their owning controls object: a detached call throws a TypeError.
function getFollowControls(
  app: BlueMapApp | null,
): BlueMapInnerControls | undefined {
  const active = app?.mapViewer?.controlsManager?.controls ?? undefined;
  if (active?.followPlayerMarker !== undefined) {
    return active;
  }
  return app?.mapControls?.followPlayerMarker === undefined
    ? undefined
    : app.mapControls;
}

function stopPlayerFollow(app: BlueMapApp | null): void {
  getFollowControls(app)?.stopFollowingPlayerMarker?.();
}

function commitCameraMutation(app: BlueMapApp | null): void {
  app?.mapViewer?.redraw?.();
  app?.mapViewer?.updateLoadedMapArea?.();
  app?.updatePageAddress?.();
}

async function resolvePlayerMarkerInActiveWorld(app: BlueMapApp, uuid: string) {
  const marker = findPlayerMarkerByUuid(app, uuid);
  const isForeign = marker?.data?.foreign ?? marker?.foreign ?? false;
  if (marker !== undefined && !isForeign) {
    return marker;
  }
  const target = await app.findPlayerMap?.(uuid);
  const targetMapId = typeof target === "string" ? target : readMapId(target);
  if (targetMapId !== null && targetMapId !== readMapId(app.mapViewer?.map)) {
    await app.switchMap?.(targetMapId, false);
  }
  return findPlayerMarkerByUuid(app, uuid);
}

export class LiveMapEngine implements LiveMapEngineContract {
  private app: BlueMapApp | null = null;
  private readonly emitter = new EngineEmitter();
  private snapshot: EngineSnapshot;
  private renderSettings: RenderSettings = { ...DEFAULT_RENDER_SETTINGS };
  private controlsSettings: ControlsSettings = { ...DEFAULT_CONTROLS_SETTINGS };
  private rafId: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private attachedCleanups: (() => void)[] = [];
  private disposed = false;

  constructor() {
    this.snapshot = this.buildSnapshot();
    this.bindBootEvents();
    if (globalThis.bluemap !== undefined) {
      this.attachApp(globalThis.bluemap);
    }
  }

  private bindBootEvents(): void {
    const onBoot = () => {
      if (globalThis.bluemap !== undefined) {
        this.attachApp(globalThis.bluemap);
      }
    };
    globalThis.addEventListener("storm:livemap-engine-ready", onBoot);
    globalThis.addEventListener("storm:livemap-engine-loaded", onBoot);
    this.attachedCleanups.push(() => {
      globalThis.removeEventListener("storm:livemap-engine-ready", onBoot);
      globalThis.removeEventListener("storm:livemap-engine-loaded", onBoot);
    });
  }

  private attachApp(app: BlueMapApp): void {
    if (this.disposed) {
      return;
    }
    if (this.app === app) {
      this.refreshSnapshot();
      this.scheduleCameraFrame();
      return;
    }
    this.app = app;

    const handleStateChange = () => {
      this.refreshSnapshot();
    };
    const handleCameraChange = () => {
      this.scheduleCameraFrame();
    };
    const handleAlert = (event: Event) => {
      const parsed = extractAlertDetail(event);
      if (parsed !== null) {
        this.emitter.emitAlert(parsed.message, parsed.level);
      }
    };

    const candidates: readonly (EventTarget | undefined)[] = [
      app.mapViewer?.events,
      app.events,
      globalThis,
    ];
    for (const target of candidates) {
      if (target === undefined) {
        continue;
      }
      target.addEventListener("bluemapMapChanged", handleStateChange);
      target.addEventListener("bluemapCameraMoved", handleCameraChange);
      target.addEventListener("bluemapMapInteraction", handleStateChange);
      target.addEventListener("bluemapAlert", handleAlert);
      this.attachedCleanups.push(() => {
        target.removeEventListener("bluemapMapChanged", handleStateChange);
        target.removeEventListener("bluemapCameraMoved", handleCameraChange);
        target.removeEventListener("bluemapMapInteraction", handleStateChange);
        target.removeEventListener("bluemapAlert", handleAlert);
      });
    }

    this.pollTimer = setInterval(() => {
      this.refreshSnapshot();
    }, PLAYER_POLL_INTERVAL_MS);

    this.refreshSnapshot();
    this.scheduleCameraFrame();
  }

  private scheduleCameraFrame(): void {
    if (this.rafId !== null || this.disposed) {
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.emitter.emitCamera(readCameraPose(this.app));
    });
  }

  private buildSnapshot(): EngineSnapshot {
    const app = this.app;
    if (app === null) {
      return {
        ready: false,
        maps: [],
        activeMapId: null,
        viewMode: "perspective",
        players: [],
        markerSets: [],
        followingPlayerUuid: null,
        followingPlayerName: null,
        renderSettings: this.renderSettings,
        controlsSettings: this.controlsSettings,
      };
    }

    const activeMapId = readMapId(app.mapViewer?.map);
    const maps = readMaps(app);
    const players = readPlayers(app, activeMapId);
    const markerSets = readMarkerSets(app);
    const followed = readFollowedPlayer(app);

    this.renderSettings = readRenderSettings(app, this.renderSettings);

    return {
      ready: true,
      maps,
      activeMapId: activeMapId ?? maps[0]?.id ?? null,
      viewMode: readViewMode(app),
      players,
      markerSets,
      followingPlayerUuid: followed.uuid,
      followingPlayerName: followed.name,
      renderSettings: this.renderSettings,
      controlsSettings: this.controlsSettings,
    };
  }

  private refreshSnapshot(): void {
    this.snapshot = this.buildSnapshot();
    this.emitter.emitState();
  }

  readonly getSnapshot = (): EngineSnapshot => this.snapshot;

  readonly getCameraPose = (): CameraPose => readCameraPose(this.app);

  readonly subscribe = (listener: () => void): (() => void) =>
    this.emitter.subscribe(listener);

  readonly onCameraFrame = (
    listener: (pose: CameraPose) => void,
  ): (() => void) =>
    this.emitter.onCameraFrame(listener, readCameraPose(this.app));

  readonly onAlert = (
    listener: (message: string, level: "info" | "warning" | "error") => void,
  ): (() => void) => this.emitter.onAlert(listener);

  readonly switchMap = async (
    mapId: string,
    resetCamera = true,
  ): Promise<boolean> => {
    const app = this.app;
    if (app?.switchMap === undefined) {
      return false;
    }
    await app.switchMap(mapId, resetCamera);
    this.refreshSnapshot();
    this.scheduleCameraFrame();
    return true;
  };

  readonly setViewMode = (mode: ViewMode): void => {
    const app = this.app;
    if (app === null) {
      return;
    }
    if (mode === "perspective") {
      app.setPerspectiveView?.(500);
    } else if (mode === "flat") {
      app.setFlatView?.(500);
    } else {
      app.setFreeFlight?.(500);
    }
    this.refreshSnapshot();
    this.scheduleCameraFrame();
  };

  readonly zoomBy = (factor: number): void => {
    const controls = getControlsTarget(this.app);
    if (controls === undefined) {
      return;
    }
    if (typeof controls.distance === "number") {
      controls.distance = Math.max(
        5,
        Math.min(25_000, controls.distance * factor),
      );
    } else {
      controls.zoom?.(factor < 1 ? -1 : 1);
    }
    commitCameraMutation(this.app);
    this.scheduleCameraFrame();
  };

  readonly resetNorth = (): void => {
    const controls = getControlsTarget(this.app);
    if (controls === undefined) {
      return;
    }
    if (controls.resetRotation === undefined) {
      controls.rotation = 0;
    } else {
      controls.resetRotation();
    }
    commitCameraMutation(this.app);
    this.scheduleCameraFrame();
  };

  readonly resetCamera = (): void => {
    const app = this.app;
    if (app === null) {
      return;
    }
    if (app.resetCamera === undefined) {
      getControlsTarget(app)?.reset?.();
    } else {
      app.resetCamera();
    }
    commitCameraMutation(app);
    this.scheduleCameraFrame();
  };

  readonly flyTo = async (
    x: number,
    y: number,
    z: number,
    distance = 180,
  ): Promise<void> => {
    const app = this.app;
    if (app === null) {
      return;
    }
    stopPlayerFollow(app);
    const controls = getControlsTarget(app);
    const pos = controls?.position;
    if (pos !== undefined) {
      if (pos.set === undefined) {
        pos.x = x;
        pos.y = y;
        pos.z = z;
      } else {
        pos.set(x, y, z);
      }
    }
    if (controls !== undefined) {
      controls.distance = distance;
    }
    commitCameraMutation(app);
    this.refreshSnapshot();
    this.scheduleCameraFrame();
    await Promise.resolve();
  };

  readonly followPlayer = async (uuid: string): Promise<boolean> => {
    const app = this.app;
    if (app === null) {
      return false;
    }
    const marker = await resolvePlayerMarkerInActiveWorld(app, uuid);
    if (marker === undefined) {
      return false;
    }

    const followControls = getFollowControls(app);
    if (followControls?.followPlayerMarker !== undefined) {
      followControls.followPlayerMarker(marker);
    } else if (marker.position !== undefined) {
      await this.flyTo(
        marker.position.x,
        marker.position.y,
        marker.position.z,
        140,
      );
    }
    this.refreshSnapshot();
    this.scheduleCameraFrame();
    return true;
  };

  readonly stopFollowing = (): void => {
    stopPlayerFollow(this.app);
    this.refreshSnapshot();
  };

  readonly toggleMarkerSet = (setId: string, visible: boolean): void => {
    const set = this.app?.mapViewer?.markers?.markerSets?.get(setId);
    if (set === undefined) {
      return;
    }
    set.visible = visible;
    set.data?.saveState?.();
    this.app?.mapViewer?.redraw?.();
    this.refreshSnapshot();
  };

  readonly setSunlight = (strength: number): void => {
    const clamped = Math.max(0, Math.min(1, strength));
    this.renderSettings = { ...this.renderSettings, sunlight: clamped };
    const uniform =
      this.app?.mapViewer?.data?.uniforms?.sunlightStrength ??
      this.app?.mapViewer?.data?.uniformValues?.sunlightStrength;
    if (this.app?.setSunlightStrength !== undefined) {
      this.app.setSunlightStrength(clamped);
    } else if (uniform !== undefined) {
      uniform.value = clamped;
      this.app?.mapViewer?.redraw?.();
    }
    this.refreshSnapshot();
  };

  readonly setSuperSampling = (scale: number): void => {
    this.renderSettings = { ...this.renderSettings, superSampling: scale };
    if (this.app?.setSuperSampling !== undefined) {
      this.app.setSuperSampling(scale);
    } else if (this.app?.mapViewer?.setSuperSampling !== undefined) {
      this.app.mapViewer.setSuperSampling(scale);
    } else if (this.app?.mapViewer !== undefined) {
      this.app.mapViewer.superSampling = scale;
      this.app.mapViewer.redraw?.();
    }
    this.refreshSnapshot();
  };

  readonly setViewDistances = (hires: number, lowres: number): void => {
    this.renderSettings = {
      ...this.renderSettings,
      hiresDistance: hires,
      lowresDistance: lowres,
    };
    if (this.app?.setHiresViewDistance !== undefined) {
      this.app.setHiresViewDistance(hires);
    } else if (this.app?.mapViewer?.data !== undefined) {
      this.app.mapViewer.data.loadedHiresViewDistance = hires;
    }
    if (this.app?.setLowresViewDistance !== undefined) {
      this.app.setLowresViewDistance(lowres);
    } else if (this.app?.mapViewer?.data !== undefined) {
      this.app.mapViewer.data.loadedLowresViewDistance = lowres;
    }
    this.app?.mapViewer?.updateLoadedMapArea?.();
    this.refreshSnapshot();
  };

  readonly setChunkBorders = (enabled: boolean): void => {
    this.renderSettings = { ...this.renderSettings, chunkBorders: enabled };
    const uniform = this.app?.mapViewer?.data?.uniforms?.chunkBorders;
    if (this.app?.setChunkBorders !== undefined) {
      this.app.setChunkBorders(enabled);
    } else if (this.app?.setShowChunkBorders !== undefined) {
      this.app.setShowChunkBorders(enabled);
    } else if (uniform !== undefined) {
      uniform.value = enabled;
      this.app?.mapViewer?.redraw?.();
    }
    this.refreshSnapshot();
  };

  readonly setPauseTileLoading = (paused: boolean): void => {
    this.renderSettings = { ...this.renderSettings, pauseTileLoading: paused };
    this.app?.setPauseTileLoading?.(paused);
    this.refreshSnapshot();
  };

  readonly setControlsSettings = (next: Partial<ControlsSettings>): void => {
    this.controlsSettings = { ...this.controlsSettings, ...next };
    this.refreshSnapshot();
  };

  readonly resetAllSettings = (): void => {
    this.app?.resetSettings?.();
    this.renderSettings = { ...DEFAULT_RENDER_SETTINGS };
    this.controlsSettings = { ...DEFAULT_CONTROLS_SETTINGS };
    this.refreshSnapshot();
  };

  readonly takeScreenshot = async (): Promise<boolean> => {
    if (this.app?.takeScreenshot !== undefined) {
      this.app.takeScreenshot();
      return true;
    }
    const canvas = this.app?.mapViewer?.renderer?.domElement;
    if (canvas === undefined) {
      return false;
    }
    const anchor = document.createElement("a");
    anchor.href = canvas.toDataURL("image/png");
    anchor.download = "livemap-screenshot.png";
    anchor.click();
    await Promise.resolve();
    return true;
  };

  readonly getPermalink = (): string => {
    if (this.app?.createLink !== undefined) {
      return this.app.createLink();
    }
    const pose = readCameraPose(this.app);
    const mapId = this.snapshot.activeMapId ?? "world";
    const base = globalThis.location.href.split("#", 1)[0] ?? "";
    return `${base}#${mapId}:${String(pose.x)}:${String(pose.y)}:${String(pose.z)}:${String(Math.round(pose.distance))}:${pose.rotation.toFixed(2)}:${pose.angle.toFixed(2)}:${pose.tilt.toFixed(2)}:0:${this.snapshot.viewMode}`;
  };

  readonly dispose = (): void => {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const cleanup of this.attachedCleanups) {
      cleanup();
    }
    this.attachedCleanups = [];
    this.emitter.clear();
  };
}
