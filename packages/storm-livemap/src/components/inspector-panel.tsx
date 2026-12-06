import { X } from "lucide-react";
import { DisplayPanel } from "#src/components/display-panel.tsx";
import type {
  InspectorTab,
  SharedInspectorProps,
} from "#src/components/inspector-props.ts";
import { LayersPanel } from "#src/components/layers-panel.tsx";
import { PlayersPanel } from "#src/components/players-panel.tsx";

export type InspectorPanelProps = SharedInspectorProps & {
  readonly onClose: () => void;
};

function panelTitle(tab: InspectorTab, playerCount: number): string {
  switch (tab) {
    case "players":
      return `Online Players (${String(playerCount)})`;
    case "layers":
      return "Map Layers";
    case "display":
      return "Display & Storm Theme";
  }
}

export function InspectorPanel({
  openTab,
  activeMapId,
  players,
  markerSets,
  followingPlayerUuid,
  detectedPlayerUuid,
  rememberedIdentity,
  themeState,
  renderSettings,
  controlsSettings,
  onClose,
  onFollowPlayer,
  onStopFollowing,
  onRememberPlayer,
  onToggleMarkerSet,
  onFlyToMarker,
  onThemeChange,
  onSetSunlight,
  onSetSuperSampling,
  onSetViewDistances,
  onSetChunkBorders,
  onSetPauseTileLoading,
  onSetControlsSettings,
  onResetAllSettings,
  onCopyServerIp,
}: InspectorPanelProps): React.JSX.Element | null {
  if (openTab === null) {
    return null;
  }

  return (
    <aside
      className="c-inspector hud-glass"
      aria-label={panelTitle(openTab, players.length)}
    >
      <div className="lm-panel-head">
        <span>{panelTitle(openTab, players.length)}</span>
        <button
          type="button"
          className="lm-close"
          aria-label="Close inspector panel"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="lm-panel-body">
        {openTab === "players" ? (
          <PlayersPanel
            players={players}
            activeMapId={activeMapId}
            followingPlayerUuid={followingPlayerUuid}
            detectedPlayerUuid={detectedPlayerUuid}
            rememberedIdentity={rememberedIdentity}
            onFollowPlayer={onFollowPlayer}
            onStopFollowing={onStopFollowing}
            onRememberPlayer={onRememberPlayer}
          />
        ) : null}

        {openTab === "layers" ? (
          <LayersPanel
            markerSets={markerSets}
            onToggleMarkerSet={onToggleMarkerSet}
            onFlyToMarker={onFlyToMarker}
          />
        ) : null}

        {openTab === "display" ? (
          <DisplayPanel
            themeState={themeState}
            renderSettings={renderSettings}
            controlsSettings={controlsSettings}
            onThemeChange={onThemeChange}
            onSetSunlight={onSetSunlight}
            onSetSuperSampling={onSetSuperSampling}
            onSetViewDistances={onSetViewDistances}
            onSetChunkBorders={onSetChunkBorders}
            onSetPauseTileLoading={onSetPauseTileLoading}
            onSetControlsSettings={onSetControlsSettings}
            onResetAllSettings={onResetAllSettings}
            onCopyServerIp={onCopyServerIp}
          />
        ) : null}
      </div>
    </aside>
  );
}
