import { useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import type { LiveMapEngine } from "#src/engine/livemap-contract.ts";
import {
  useLiveMapActions,
  useLiveMapShortcuts,
} from "#src/engine/use-livemap-actions.ts";
import {
  useWorldPlayers,
  type ReadPlayersIn,
} from "#src/engine/use-world-players.ts";
import { MapSearch } from "#src/next/map-search.tsx";
import { AboutPanel, PlayersPanel } from "#src/next/panels.tsx";
import { Coordinates, StatusBanner, Toast } from "#src/next/status.tsx";
import { Tools } from "#src/next/tools.tsx";
import { WorldBar } from "#src/next/world-bar.tsx";
import { getStormWorldName } from "#src/worlds/storm-worlds.ts";

/** Below this the panels sit under the map's tools, so they start closed. */
const NARROW = "(width <= 800px)";

/**
 * The shared menu and the world bar take their own rows above the map.
 * Everything in the stage floats over the map, which stays usable around it.
 */
export function Frame({
  engine,
  mockPreview,
  searchSlot,
  readPlayersIn,
}: {
  readonly engine: LiveMapEngine;
  readonly mockPreview: boolean;
  /** The place for the search box in the shared menu. */
  readonly searchSlot: HTMLElement;
  readonly readPlayersIn: ReadPlayersIn;
}): React.JSX.Element {
  const searchRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const askForName = useCallback(() => {
    const input = nameRef.current;
    const panel = input?.closest("details");
    if (panel !== null && panel !== undefined) {
      panel.open = true;
    }
    input?.focus();
  }, []);
  const leaveSearch = useCallback(() => {
    searchRef.current?.blur();
  }, []);
  useLiveMapShortcuts({ searchInputRef: searchRef, onEscape: leaveSearch });
  const actions = useLiveMapActions({ engine, onNeedsIdentity: askForName });
  const { snapshot, autoLocate, activeMap } = actions;
  const { players, counts } = useWorldPlayers(readPlayersIn, snapshot);

  return (
    <>
      {createPortal(
        <MapSearch
          inputRef={searchRef}
          players={players}
          markerSets={snapshot.markerSets}
          defaultY={activeMap?.startPos.y ?? 65}
          onSelect={actions.selectSearchResult}
        />,
        searchSlot,
      )}
      <WorldBar
        maps={snapshot.maps}
        activeMapId={snapshot.activeMapId}
        counts={counts}
        onSwitchMap={actions.switchMap}
        onCopyServerIp={actions.copyServerIp}
      />
      <main className="lmStage" data-mock-preview={mockPreview}>
        <h1 className="stormVisuallyHidden">LiveMap</h1>
        <Tools
          activeMap={activeMap}
          viewMode={snapshot.viewMode}
          isFullscreen={actions.isFullscreen}
          onZoomIn={actions.zoomIn}
          onZoomOut={actions.zoomOut}
          onResetNorth={actions.resetNorth}
          onResetCamera={actions.resetCamera}
          onLocateMe={actions.locateMe}
          onSetViewMode={engine.setViewMode}
          onScreenshot={actions.screenshot}
          onCopyPermalink={actions.copyPermalink}
          onToggleFullscreen={actions.toggleFullscreen}
        />
        <div className="lmMessages">
          <StatusBanner
            followingPlayerName={snapshot.followingPlayerName}
            viewMode={snapshot.viewMode}
            centeredPlayer={autoLocate.centeredPlayer}
            disambiguationPlayers={autoLocate.disambiguationPlayers}
            onStopFollowing={actions.stopFollowingFromBanner}
            onStopFlying={() => {
              engine.setViewMode("perspective");
            }}
            onFollowPlayer={actions.followPlayer}
            onNotMe={autoLocate.clearNotMe}
            onChoosePlayer={actions.chooseDisambiguatedPlayer}
            onDismiss={autoLocate.dismissBanner}
          />
          <Toast message={actions.toastMessage} />
        </div>
        <aside className="lmPanels" aria-label="Map panels">
          <PlayersPanel
            players={players}
            followingPlayerUuid={snapshot.followingPlayerUuid}
            rememberedName={autoLocate.rememberedIdentity?.name ?? ""}
            nameInputRef={nameRef}
            startsOpen={!globalThis.matchMedia(NARROW).matches}
            onFollowPlayer={actions.followPlayer}
            onStopFollowing={actions.stopFollowing}
            onRememberPlayer={autoLocate.rememberPlayer}
          />
          <AboutPanel engineVersion={snapshot.engineVersion} />
        </aside>
        {activeMap === undefined ? null : (
          <Coordinates
            engine={engine}
            worldName={getStormWorldName(activeMap.id, activeMap.name)}
            onCopy={actions.copyCoords}
          />
        )}
      </main>
    </>
  );
}
