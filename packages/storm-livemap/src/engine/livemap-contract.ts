import { z } from "zod";

export const ViewModeSchema = z.enum(["perspective", "flat", "free"]);
export type ViewMode = z.infer<typeof ViewModeSchema>;

export type Vector3Like = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type MapSummary = {
  readonly id: string;
  readonly name: string;
  readonly sorting: number;
  readonly startPos: Vector3Like;
  readonly perspectiveView: boolean;
  readonly flatView: boolean;
  readonly freeFlightView: boolean;
  readonly skyColor?: string;
};

export type OnlinePlayer = {
  readonly uuid: string;
  readonly name: string;
  readonly foreign: boolean;
  readonly mapId: string | null;
  readonly position: Vector3Like;
  readonly headUrl: string;
};

export type MarkerItem = {
  readonly id: string;
  readonly setId: string;
  readonly label: string;
  readonly detail?: string;
  readonly position: Vector3Like;
  readonly listed: boolean;
};

export type MarkerSetSummary = {
  readonly id: string;
  readonly label: string;
  readonly visible: boolean;
  readonly toggleable: boolean;
  readonly count: number;
  readonly markers: readonly MarkerItem[];
};

export type CameraPose = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly distance: number;
  readonly rotation: number;
  readonly angle: number;
  readonly tilt: number;
};

export type RenderSettings = {
  readonly sunlight: number;
  readonly superSampling: number;
  readonly hiresDistance: number;
  readonly lowresDistance: number;
  readonly chunkBorders: boolean;
  readonly pauseTileLoading: boolean;
};

export type ControlsSettings = {
  readonly mouseSensitivity: number;
  readonly invertMouse: boolean;
  readonly screenshotToClipboard: boolean;
};

export type EngineSnapshot = {
  readonly ready: boolean;
  readonly maps: readonly MapSummary[];
  readonly activeMapId: string | null;
  readonly viewMode: ViewMode;
  readonly players: readonly OnlinePlayer[];
  readonly markerSets: readonly MarkerSetSummary[];
  readonly followingPlayerUuid: string | null;
  readonly followingPlayerName: string | null;
  readonly renderSettings: RenderSettings;
  readonly controlsSettings: ControlsSettings;
  /** BlueMap's own version from its settings.json; null until it has loaded. */
  readonly engineVersion: string | null;
};

export type LiveMapEngine = {
  readonly getSnapshot: () => EngineSnapshot;
  readonly getCameraPose: () => CameraPose;
  readonly subscribe: (listener: () => void) => () => void;
  readonly onCameraFrame: (listener: (pose: CameraPose) => void) => () => void;
  readonly onAlert: (
    listener: (message: string, level: "info" | "warning" | "error") => void,
  ) => () => void;
  readonly switchMap: (
    mapId: string,
    resetCamera?: boolean,
  ) => Promise<boolean>;
  readonly setViewMode: (mode: ViewMode) => void;
  readonly zoomBy: (factor: number) => void;
  readonly resetNorth: () => void;
  readonly resetCamera: () => void;
  readonly flyTo: (
    x: number,
    y: number,
    z: number,
    distance?: number,
  ) => Promise<void>;
  readonly followPlayer: (uuid: string) => Promise<boolean>;
  readonly stopFollowing: () => void;
  readonly toggleMarkerSet: (setId: string, visible: boolean) => void;
  readonly setSunlight: (strength: number) => void;
  readonly setSuperSampling: (scale: number) => void;
  readonly setViewDistances: (hires: number, lowres: number) => void;
  readonly setChunkBorders: (enabled: boolean) => void;
  readonly setPauseTileLoading: (paused: boolean) => void;
  readonly setControlsSettings: (next: Partial<ControlsSettings>) => void;
  readonly resetAllSettings: () => void;
  readonly takeScreenshot: () => Promise<boolean>;
  readonly getPermalink: () => string;
  readonly dispose: () => void;
};

export const LocateMatchSchema = z.object({
  uuid: z.string().min(1),
  name: z.string().min(1),
});
export type LocateMatch = z.infer<typeof LocateMatchSchema>;

export const LocateMeResponseSchema = z.object({
  matches: z.array(LocateMatchSchema),
});
export type LocateMeResponse = z.infer<typeof LocateMeResponseSchema>;

export const RememberedIdentitySchema = z.object({
  uuid: z.string().min(1).optional(),
  name: z.string().min(1),
});
export type RememberedIdentity = z.infer<typeof RememberedIdentitySchema>;

export const StormViewerSchema = z
  .object({
    id: z.number().int().positive().optional(),
    username: z.string().min(1),
    minecraftName: z.string().min(1).nullable().optional(),
    avatar: z.url().nullable().optional(),
    profile: z.url().optional(),
    alerts: z.number().int().nonnegative().optional(),
    conversations: z.number().int().nonnegative().optional(),
  })
  .nullable();
export type StormViewer = z.infer<typeof StormViewerSchema>;

export const StormViewerEventDetailSchema = z.object({
  viewer: StormViewerSchema,
  links: z
    .object({
      login: z.url().optional(),
      register: z.url().nullable().optional(),
      account: z.url().optional(),
      logout: z.url().optional(),
    })
    .optional(),
});
export type StormViewerEventDetail = z.infer<
  typeof StormViewerEventDetailSchema
>;

/* ─── BlueMap 5.31 runtime shape (`window.bluemap`) ─── */

export type BlueMapVector3 = {
  x: number;
  y: number;
  z: number;
  set?: (x: number, y: number, z: number) => void;
};

export type BlueMapMarkerData = {
  readonly id?: string;
  readonly label?: string;
  readonly detail?: string;
  readonly listed?: boolean;
  readonly playerUuid?: string;
  readonly name?: string;
  readonly foreign?: boolean;
  readonly playerHead?: string;
};

export type BlueMapPlayerMarker = {
  readonly data?: BlueMapMarkerData;
  readonly playerUuid?: string;
  readonly id?: string;
  readonly markerId?: string;
  readonly name?: string;
  readonly label?: string;
  readonly detail?: string;
  readonly listed?: boolean;
  readonly foreign?: boolean;
  readonly position?: BlueMapVector3;
  readonly visible?: boolean;
};

export type BlueMapMarkerObject = BlueMapPlayerMarker;

export type BlueMapMarkerSetObject = {
  readonly data?: {
    readonly id?: string;
    readonly label?: string;
    readonly toggleable?: boolean;
    readonly visible?: boolean;
    readonly saveState?: () => void;
  };
  readonly id?: string;
  readonly markerSetId?: string;
  readonly label?: string;
  visible: boolean;
  readonly toggleable?: boolean;
  readonly markers?: Map<string, BlueMapMarkerObject>;
  readonly markerSets?: Map<string, BlueMapMarkerSetObject>;
};

/** Holds the shown world's layers. It is one of three.js's objects. */
export type BlueMapRootMarkerSet = {
  readonly markerSets?: Map<string, BlueMapMarkerSetObject>;
  readonly addEventListener?: (
    type: "childadded",
    listener: (event: { readonly child: BlueMapMarkerSetObject }) => void,
  ) => void;
};

export type BlueMapMapObject = {
  readonly data?: {
    readonly id?: string;
    readonly name?: string;
    readonly sorting?: number;
    readonly startPos?: { readonly x?: number; readonly z?: number };
    readonly perspectiveView?: boolean;
    readonly flatView?: boolean;
    readonly freeFlightView?: boolean;
    readonly skyColor?: {
      readonly r?: number;
      readonly g?: number;
      readonly b?: number;
    };
  };
  readonly id?: string;
  readonly name?: string;
};

export type BlueMapInnerControls = {
  readonly data?: {
    readonly followingPlayer?: BlueMapPlayerMarker | null;
  };
  readonly followingPlayerMarker?: BlueMapPlayerMarker | null;
  // Prototype methods that use `this.data`; never call them detached.
  readonly followPlayerMarker?: (marker: BlueMapPlayerMarker) => void;
  readonly stopFollowingPlayerMarker?: () => void;
  readonly resetRotation?: () => void;
  readonly reset?: () => void;
  readonly zoom?: (delta: number) => void;
};

export type BlueMapControlsManager = {
  readonly position?: BlueMapVector3;
  distance?: number;
  rotation?: number;
  angle?: number;
  tilt?: number;
  ortho?: number;
  readonly controls?: BlueMapInnerControls | null;
  readonly resetRotation?: () => void;
  readonly reset?: () => void;
  readonly zoom?: (delta: number) => void;
};

export type BlueMapApp = {
  readonly settings?: {
    readonly version?: string;
    readonly maps?: readonly string[];
    readonly startLocation?: string;
  };
  readonly maps?: readonly BlueMapMapObject[];
  readonly mapsMap?: Map<string, BlueMapMapObject>;
  readonly appState?: {
    readonly maps?: readonly {
      readonly id: string;
      readonly name: string;
      readonly sorting?: number;
    }[];
    readonly controls?: {
      readonly state?: string;
      mouseSensitivity?: number;
      invertMouse?: boolean;
      pauseTileLoading?: boolean;
      readonly showZoomButtons?: boolean;
    };
    readonly menu?: {
      readonly isOpen?: boolean;
    };
    readonly screenshot?: {
      readonly clipboard?: boolean;
    };
    readonly theme?: string | null;
    readonly debug?: boolean;
  };
  readonly mapViewer?: {
    readonly map?: BlueMapMapObject | null;
    readonly events?: EventTarget;
    readonly controlsManager?: BlueMapControlsManager;
    superSampling?: number;
    readonly data?: {
      readonly uniforms?: {
        readonly sunlightStrength?: { value: number };
        readonly chunkBorders?: { value: boolean };
      };
      readonly uniformValues?: {
        readonly sunlightStrength?: { value: number };
      };
      readonly superSampling?: number;
      loadedHiresViewDistance?: number;
      loadedLowresViewDistance?: number;
    };
    readonly markers?: BlueMapRootMarkerSet;
    readonly camera?: {
      readonly position?: BlueMapVector3;
    };
    readonly renderer?: {
      readonly domElement?: HTMLCanvasElement;
    };
    readonly redraw?: () => void;
    readonly updateLoadedMapArea?: () => void;
    readonly clearTileCache?: () => void;
  };
  readonly mapControls?: BlueMapInnerControls & {
    readonly position?: BlueMapVector3;
    distance?: number;
    rotation?: number;
    angle?: number;
    tilt?: number;
  };
  readonly freeFlightControls?: {
    readonly position?: BlueMapVector3;
    rotation?: number;
    angle?: number;
    tilt?: number;
  };
  readonly playerMarkerManager?: {
    readonly getPlayerMarkerSet?: (
      create?: boolean,
    ) => { readonly markers?: Map<string, BlueMapPlayerMarker> } | undefined;
    readonly markers?: Map<string, BlueMapPlayerMarker>;
    readonly markerSet?: {
      readonly markers?: Map<string, BlueMapPlayerMarker>;
    };
  };
  readonly switchMap?: (mapId: string, resetCamera?: boolean) => Promise<void>;
  readonly setPerspectiveView?: (
    transition?: number,
    minDistance?: number,
  ) => void;
  readonly setFlatView?: (transition?: number, minDistance?: number) => void;
  readonly setFreeFlight?: (transition?: number, targetY?: number) => void;
  readonly resetCamera?: () => void;
  readonly findPlayerMap?: (
    playerUuid: string,
  ) => Promise<string | BlueMapMapObject | undefined>;
  readonly setSunlightStrength?: (strength: number) => void;
  readonly setChunkBorders?: (enabled: boolean) => void;
  readonly updateControlsSettings?: () => void;
  readonly setScreenshotClipboard?: (clipboard: boolean) => void;
  readonly saveUserSettings?: () => void;
  /** What it last stored. It stores a setting only when it differs. */
  readonly savedUserSettings?: Map<string, unknown>;
  readonly updatePageAddress?: () => void;
  readonly takeScreenshot?: () => void;
  readonly resetSettings?: () => void;
  readonly createLink?: () => string;
  readonly events?: EventTarget;
};

declare global {
  var bluemap: BlueMapApp | undefined;
}
