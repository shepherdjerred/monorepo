import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { BottomSpatialDock } from "#src/components/bottom-spatial-dock.tsx";
import { CoordinateHud } from "#src/components/coordinate-hud.tsx";
import type { InspectorTab } from "#src/components/inspector-props.ts";
import { StatusBanner } from "#src/components/status-banner.tsx";
import { StormIsland } from "#src/components/storm-island.tsx";
import { ToastRegion } from "#src/components/toast-region.tsx";
import { WebGlFallback } from "#src/components/webgl-fallback.tsx";
import type {
  LiveMapEngine as LiveMapEngineContract,
  LocateMatch,
} from "#src/engine/livemap-contract.ts";
import {
  useLiveMapActions,
  useLiveMapShortcuts,
} from "#src/engine/use-livemap-actions.ts";
import { useStormTheme } from "#src/theme/storm-theme-bridge.ts";

type AppProps = LiveMapHudProps & { readonly webGlSupported?: boolean };

export function App({
  webGlSupported = true,
  ...hud
}: AppProps): React.JSX.Element {
  const [queryClient] = useState(() => new QueryClient());
  if (!webGlSupported) {
    return <WebGlFallback />;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <LiveMapHud {...hud} />
    </QueryClientProvider>
  );
}

type LiveMapHudProps = {
  readonly engine: LiveMapEngineContract;
  readonly mockPreview?: boolean;
  readonly locateApiUrl?: string | null;
  readonly initialIpMatches?: readonly LocateMatch[];
};

function LiveMapHud({
  engine,
  mockPreview = false,
  locateApiUrl,
  initialIpMatches,
}: LiveMapHudProps): React.JSX.Element {
  const { state: themeState, setPreferences: setThemePreferences } =
    useStormTheme();
  const [openTab, setOpenTab] = useState<InspectorTab | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const closeTab = useCallback(() => {
    setOpenTab(null);
  }, []);
  const openPlayers = useCallback(() => {
    setOpenTab("players");
  }, []);
  const handleToggleTab = useCallback((tab: InspectorTab) => {
    setOpenTab((prev) => (prev === tab ? null : tab));
  }, []);

  useLiveMapShortcuts({ searchInputRef, onEscape: closeTab });
  const actions = useLiveMapActions({
    engine,
    onNeedsIdentity: openPlayers,
    ...(locateApiUrl === undefined ? {} : { locateApiUrl }),
    ...(initialIpMatches === undefined ? {} : { initialIpMatches }),
  });
  const { snapshot, autoLocate } = actions;

  return (
    <div
      className="lm-hud-root"
      data-mock-preview={mockPreview ? "true" : "false"}
    >
      {mockPreview ? (
        <div className="lm-mock-backdrop" aria-hidden="true">
          <div className="lm-mock-grid" />
        </div>
      ) : null}

      <section className="c-top-wrap" aria-label="Storm LiveMap command bar">
        <StormIsland
          maps={snapshot.maps}
          activeMapId={snapshot.activeMapId}
          players={snapshot.players}
          markerSets={snapshot.markerSets}
          forumViewer={actions.forumViewer}
          themeState={themeState}
          displayPanelOpen={openTab === "display"}
          searchInputRef={searchInputRef}
          onSwitchMap={actions.switchMap}
          onToggleDisplayPanel={() => {
            handleToggleTab("display");
          }}
          onSelectSearchResult={actions.selectSearchResult}
          onCopyServerIp={actions.copyServerIp}
        />

        <LoadingBlock
          values={{ locate: autoLocate.locateQueryState }}
          fallback={null}
          renderError={() => null}
        >
          {() => (
            <StatusBanner
              followingPlayerName={snapshot.followingPlayerName}
              viewMode={snapshot.viewMode}
              centeredPlayer={autoLocate.centeredPlayer}
              disambiguationPlayers={autoLocate.disambiguationPlayers}
              onStopFollowing={actions.stopFollowingFromBanner}
              onFollowPlayer={actions.followPlayer}
              onNotMe={autoLocate.clearNotMe}
              onChooseDisambiguated={actions.chooseDisambiguatedPlayer}
              onDismissBanner={autoLocate.dismissBanner}
              onExitFreeFlight={() => {
                engine.setViewMode("perspective");
              }}
            />
          )}
        </LoadingBlock>
      </section>

      <CoordinateHud engine={engine} onCopyCoords={actions.copyCoords} />

      <BottomSpatialDock
        engine={engine}
        activeMap={actions.activeMap}
        activeMapId={snapshot.activeMapId}
        viewMode={snapshot.viewMode}
        players={snapshot.players}
        markerSets={snapshot.markerSets}
        followingPlayerUuid={snapshot.followingPlayerUuid}
        detectedPlayerUuid={autoLocate.detectedPlayer?.uuid ?? null}
        rememberedIdentity={autoLocate.rememberedIdentity}
        openTab={openTab}
        isFullscreen={actions.isFullscreen}
        themeState={themeState}
        renderSettings={snapshot.renderSettings}
        controlsSettings={snapshot.controlsSettings}
        engineVersion={snapshot.engineVersion}
        onToggleTab={handleToggleTab}
        onCloseTab={closeTab}
        onLocateMe={actions.locateMe}
        onSetViewMode={(mode) => {
          engine.setViewMode(mode);
        }}
        onResetNorth={actions.resetNorth}
        onZoomIn={actions.zoomIn}
        onZoomOut={actions.zoomOut}
        onResetCamera={actions.resetCamera}
        onScreenshot={actions.screenshot}
        onCopyPermalink={actions.copyPermalink}
        onToggleFullscreen={actions.toggleFullscreen}
        onFollowPlayer={actions.followPlayer}
        onStopFollowing={actions.stopFollowing}
        onRememberPlayer={autoLocate.rememberPlayer}
        onToggleMarkerSet={(setId, visible) => {
          engine.toggleMarkerSet(setId, visible);
        }}
        onFlyToMarker={actions.flyToMarker}
        onThemeChange={setThemePreferences}
        onSetSunlight={(strength) => {
          engine.setSunlight(strength);
        }}
        onSetSuperSampling={(scale) => {
          engine.setSuperSampling(scale);
        }}
        onSetViewDistances={(hires, lowres) => {
          engine.setViewDistances(hires, lowres);
        }}
        onSetChunkBorders={(enabled) => {
          engine.setChunkBorders(enabled);
        }}
        onSetPauseTileLoading={(paused) => {
          engine.setPauseTileLoading(paused);
        }}
        onSetControlsSettings={(next) => {
          engine.setControlsSettings(next);
        }}
        onResetAllSettings={actions.resetAllSettings}
      />

      <ToastRegion message={actions.toastMessage} />
    </div>
  );
}
