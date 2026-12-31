import type {
  CameraPose,
  ControlsSettings,
  EngineSnapshot,
  LiveMapEngine,
  MapSummary,
  MarkerSetSummary,
  OnlinePlayer,
  RenderSettings,
  ViewMode,
} from "#src/engine/livemap-contract.ts";
import {
  DEFAULT_CONTROLS_SETTINGS,
  DEFAULT_RENDER_SETTINGS,
} from "#src/engine/livemap-readers.ts";
import { EngineEmitter } from "#src/engine/engine-emitter.ts";
import {
  createDefaultMarkerSets,
  DEFAULT_MOCK_MAPS,
  DEFAULT_MOCK_PLAYERS,
} from "#src/engine/mock-fixtures.ts";

export type MockEngineOptions = {
  readonly initialMapId?: string;
  readonly players?: readonly OnlinePlayer[];
  readonly maps?: readonly MapSummary[];
};

export class MockLiveMapEngine implements LiveMapEngine {
  private readonly maps: readonly MapSummary[];
  private activeMapId: string;
  private viewMode: ViewMode = "perspective";
  private readonly allPlayers: OnlinePlayer[];
  private markerSets: MarkerSetSummary[];
  private followingUuid: string | null = null;
  private pose: CameraPose;
  private renderSettings: RenderSettings = { ...DEFAULT_RENDER_SETTINGS };
  private controlsSettings: ControlsSettings = { ...DEFAULT_CONTROLS_SETTINGS };
  private snapshot: EngineSnapshot;
  private readonly emitter = new EngineEmitter();

  constructor(options: MockEngineOptions = {}) {
    this.maps = options.maps ?? DEFAULT_MOCK_MAPS;
    this.activeMapId = options.initialMapId ?? "world";
    this.allPlayers = [...(options.players ?? DEFAULT_MOCK_PLAYERS)];
    this.markerSets = createDefaultMarkerSets(this.activeMapId);
    const active = this.maps.find((m) => m.id === this.activeMapId);
    this.pose = {
      x: active?.startPos.x ?? 68,
      y: active?.startPos.y ?? 69,
      z: active?.startPos.z ?? 66,
      distance: 220,
      rotation: 0.31,
      angle: 0.55,
      tilt: 0,
    };
    this.snapshot = this.buildSnapshot();
  }

  private buildSnapshot(): EngineSnapshot {
    const players = this.allPlayers.map((player) => ({
      ...player,
      foreign: player.mapId !== null && player.mapId !== this.activeMapId,
    }));
    const followed =
      this.followingUuid === null
        ? null
        : (players.find((p) => p.uuid === this.followingUuid) ?? null);
    return {
      ready: true,
      maps: this.maps,
      activeMapId: this.activeMapId,
      viewMode: this.viewMode,
      players,
      markerSets: this.markerSets,
      followingPlayerUuid: followed?.uuid ?? null,
      followingPlayerName: followed?.name ?? null,
      renderSettings: this.renderSettings,
      controlsSettings: this.controlsSettings,
      // Only a running BlueMap knows its version.
      engineVersion: null,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    this.emitter.emitState();
  }

  private emitCamera(): void {
    this.emitter.emitCamera(this.pose);
  }

  readonly getSnapshot = (): EngineSnapshot => this.snapshot;

  readonly getCameraPose = (): CameraPose => this.pose;

  readonly subscribe = (listener: () => void): (() => void) =>
    this.emitter.subscribe(listener);

  readonly onCameraFrame = (
    listener: (pose: CameraPose) => void,
  ): (() => void) => this.emitter.onCameraFrame(listener, this.pose);

  readonly onAlert = (
    listener: (message: string, level: "info" | "warning" | "error") => void,
  ): (() => void) => this.emitter.onAlert(listener);

  readonly switchMap = async (
    mapId: string,
    resetCamera = true,
  ): Promise<boolean> => {
    const target = this.maps.find((m) => m.id === mapId);
    if (target === undefined) {
      return false;
    }
    this.activeMapId = target.id;
    this.markerSets = createDefaultMarkerSets(target.id);
    if (resetCamera) {
      this.pose = {
        ...this.pose,
        x: target.startPos.x,
        y: target.startPos.y,
        z: target.startPos.z,
        distance: 220,
      };
    }
    this.emit();
    this.emitCamera();
    await Promise.resolve();
    return true;
  };

  readonly setViewMode = (mode: ViewMode): void => {
    this.viewMode = mode;
    if (mode === "flat") {
      this.pose = { ...this.pose, rotation: 0 };
    }
    this.emit();
    this.emitCamera();
  };

  readonly zoomBy = (factor: number): void => {
    this.pose = {
      ...this.pose,
      distance: Math.max(10, Math.min(10_000, this.pose.distance * factor)),
    };
    this.emitCamera();
  };

  readonly resetNorth = (): void => {
    this.pose = { ...this.pose, rotation: 0 };
    this.emitCamera();
  };

  readonly resetCamera = (): void => {
    const active = this.maps.find((m) => m.id === this.activeMapId);
    this.pose = {
      x: active?.startPos.x ?? 0,
      y: active?.startPos.y ?? 65,
      z: active?.startPos.z ?? 0,
      distance: 220,
      rotation: 0,
      angle: 0.55,
      tilt: 0,
    };
    this.emitCamera();
  };

  readonly flyTo = async (
    x: number,
    y: number,
    z: number,
    distance = 160,
  ): Promise<void> => {
    this.followingUuid = null;
    this.pose = {
      ...this.pose,
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      distance,
    };
    this.emit();
    this.emitCamera();
    await Promise.resolve();
  };

  readonly followPlayer = async (uuid: string): Promise<boolean> => {
    const player = this.allPlayers.find((p) => p.uuid === uuid);
    if (player === undefined) {
      return false;
    }
    if (player.mapId !== null && player.mapId !== this.activeMapId) {
      await this.switchMap(player.mapId, false);
    }
    this.followingUuid = player.uuid;
    this.pose = {
      ...this.pose,
      x: Math.round(player.position.x),
      y: Math.round(player.position.y),
      z: Math.round(player.position.z),
      distance: 120,
    };
    this.emit();
    this.emitCamera();
    return true;
  };

  readonly stopFollowing = (): void => {
    this.followingUuid = null;
    this.emit();
  };

  readonly toggleMarkerSet = (setId: string, visible: boolean): void => {
    this.markerSets = this.markerSets.map((set) =>
      set.id === setId ? { ...set, visible } : set,
    );
    this.emit();
  };

  readonly setSunlight = (strength: number): void => {
    this.renderSettings = {
      ...this.renderSettings,
      sunlight: Math.max(0, Math.min(1, strength)),
    };
    this.emit();
  };

  readonly setSuperSampling = (scale: number): void => {
    this.renderSettings = { ...this.renderSettings, superSampling: scale };
    this.emit();
  };

  readonly setViewDistances = (hires: number, lowres: number): void => {
    this.renderSettings = {
      ...this.renderSettings,
      hiresDistance: hires,
      lowresDistance: lowres,
    };
    this.emit();
  };

  readonly setChunkBorders = (enabled: boolean): void => {
    this.renderSettings = { ...this.renderSettings, chunkBorders: enabled };
    this.emit();
  };

  readonly setPauseTileLoading = (paused: boolean): void => {
    this.renderSettings = { ...this.renderSettings, pauseTileLoading: paused };
    this.emit();
  };

  readonly setControlsSettings = (next: Partial<ControlsSettings>): void => {
    this.controlsSettings = { ...this.controlsSettings, ...next };
    this.emit();
  };

  readonly resetAllSettings = (): void => {
    this.renderSettings = { ...DEFAULT_RENDER_SETTINGS };
    this.controlsSettings = { ...DEFAULT_CONTROLS_SETTINGS };
    this.emit();
  };

  readonly takeScreenshot = async (): Promise<boolean> => {
    await Promise.resolve();
    return true;
  };

  readonly getPermalink = (): string => {
    const base =
      typeof window === "undefined"
        ? "https://livemap.ts-mc.net/"
        : (globalThis.location.href.split("#", 1)[0] ??
          "https://livemap.ts-mc.net/");
    return `${base}#${this.activeMapId}:${String(this.pose.x)}:${String(this.pose.y)}:${String(this.pose.z)}:${String(Math.round(this.pose.distance))}:${this.pose.rotation.toFixed(2)}:${this.pose.angle.toFixed(2)}:${this.pose.tilt.toFixed(2)}:0:${this.viewMode}`;
  };

  readonly dispose = (): void => {
    this.emitter.clear();
  };
}
