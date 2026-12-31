import type {
  ControlsSettings,
  MarkerItem,
  MarkerSetSummary,
  OnlinePlayer,
  RememberedIdentity,
  RenderSettings,
} from "#src/engine/livemap-contract.ts";
import type {
  StormAppearance,
  StormThemeState,
} from "#src/theme/storm-theme-bridge.ts";

export type InspectorTab = "players" | "layers" | "display";

export type SharedInspectorProps = {
  readonly openTab: InspectorTab | null;
  readonly activeMapId: string | null;
  readonly players: readonly OnlinePlayer[];
  readonly markerSets: readonly MarkerSetSummary[];
  readonly followingPlayerUuid: string | null;
  readonly detectedPlayerUuid: string | null;
  readonly rememberedIdentity: RememberedIdentity | null;
  readonly themeState: StormThemeState;
  readonly renderSettings: RenderSettings;
  readonly controlsSettings: ControlsSettings;
  readonly engineVersion: string | null;
  readonly onFollowPlayer: (player: OnlinePlayer) => void;
  readonly onStopFollowing: () => void;
  readonly onRememberPlayer: (identity: {
    readonly uuid?: string;
    readonly name: string;
  }) => void;
  readonly onToggleMarkerSet: (setId: string, visible: boolean) => void;
  readonly onFlyToMarker: (marker: MarkerItem) => void;
  readonly onThemeChange: (next: {
    readonly appearance?: StormAppearance;
    readonly themeChoice?: string;
  }) => void;
  readonly onSetSunlight: (strength: number) => void;
  readonly onSetSuperSampling: (scale: number) => void;
  readonly onSetViewDistances: (hires: number, lowres: number) => void;
  readonly onSetChunkBorders: (enabled: boolean) => void;
  readonly onSetPauseTileLoading: (paused: boolean) => void;
  readonly onSetControlsSettings: (next: Partial<ControlsSettings>) => void;
  readonly onResetAllSettings: () => void;
};
