import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BottomSpatialDock } from "#src/components/bottom-spatial-dock.tsx";
import { CoordinateHud } from "#src/components/coordinate-hud.tsx";
import type { InspectorTab } from "#src/components/inspector-props.ts";
import { StatusBanner } from "#src/components/status-banner.tsx";
import { StormIsland } from "#src/components/storm-island.tsx";
import { ToastRegion } from "#src/components/toast-region.tsx";
import { WebGlFallback } from "#src/components/webgl-fallback.tsx";
import { LiveMapEngine } from "#src/engine/livemap-bridge.ts";
import { supportsWebGl2 } from "#src/engine/livemap-readers.ts";
import type {
  LiveMapEngine as LiveMapEngineContract,
  LocateMatch,
  MarkerItem,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import {
  reportEngineFailure,
  useAutoLocate,
  useEngineSnapshot,
  useForumViewer,
} from "#src/engine/use-livemap.ts";
import { useStormTheme } from "#src/theme/storm-theme-bridge.ts";
import type { SearchResult } from "#src/worlds/search.ts";
import { getStormWorldMeta } from "#src/worlds/storm-worlds.ts";

export type AppProps = {
  readonly engine?: LiveMapEngineContract;
  readonly webGlSupported?: boolean;
  readonly locateApiUrl?: string | null;
  readonly initialIpMatches?: readonly LocateMatch[];
};

function isMockModeRequested(): boolean {
  return (
    typeof window !== "undefined" &&
    new URLSearchParams(globalThis.location.search).get("mock") === "1"
  );
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !("clipboard" in navigator)) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function App({
  engine: providedEngine,
  webGlSupported,
  locateApiUrl,
  initialIpMatches,
}: AppProps): React.JSX.Element {
  const [queryClient] = useState(() => new QueryClient());
  const mockMode = useMemo(
    () => providedEngine === undefined && isMockModeRequested(),
    [providedEngine],
  );
  const ownedEngineRef = useRef<LiveMapEngineContract | null>(null);
  if (providedEngine === undefined && ownedEngineRef.current === null) {
    ownedEngineRef.current = mockMode
      ? new MockLiveMapEngine()
      : new LiveMapEngine();
  }
  const activeEngine = providedEngine ?? ownedEngineRef.current;

  useEffect(() => {
    return () => {
      ownedEngineRef.current?.dispose();
      ownedEngineRef.current = null;
    };
  }, []);

  const hasWebGl = useMemo(
    () =>
      webGlSupported ??
      (mockMode || providedEngine !== undefined || supportsWebGl2()),
    [mockMode, providedEngine, webGlSupported],
  );

  if (!hasWebGl || activeEngine === null) {
    return <WebGlFallback />;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <LiveMapHud
        engine={activeEngine}
        mockPreview={mockMode}
        {...(locateApiUrl === undefined ? {} : { locateApiUrl })}
        {...(initialIpMatches === undefined ? {} : { initialIpMatches })}
      />
    </QueryClientProvider>
  );
}

type LiveMapHudProps = {
  readonly engine: LiveMapEngineContract;
  readonly mockPreview: boolean;
  readonly locateApiUrl?: string | null;
  readonly initialIpMatches?: readonly LocateMatch[];
};

function LiveMapHud({
  engine,
  mockPreview,
  locateApiUrl,
  initialIpMatches,
}: LiveMapHudProps): React.JSX.Element {
  const snapshot = useEngineSnapshot(engine);
  const forumViewer = useForumViewer();
  const { state: themeState, setPreferences: setThemePreferences } =
    useStormTheme();

  const [openTab, setOpenTab] = useState<InspectorTab | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 2400);
  }, []);

  const runEngineAction = useCallback(
    (failureMessage: string, action: () => Promise<void>) => {
      void (async () => {
        try {
          await action();
        } catch (error: unknown) {
          reportEngineFailure(showToast, failureMessage, error);
        }
      })();
    },
    [showToast],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return engine.onAlert((message) => {
      showToast(message);
    });
  }, [engine, showToast]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement !== null);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const inEditable =
        target instanceof Element &&
        target.matches("input, textarea, select, [contenteditable]");

      if (
        (!inEditable &&
          !event.ctrlKey &&
          !event.metaKey &&
          event.key === "/") ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (event.key === "Escape") {
        setOpenTab(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const autoLocate = useAutoLocate({
    engine,
    snapshot,
    verifiedMinecraftName: forumViewer.viewer?.minecraftName ?? null,
    ...(locateApiUrl === undefined ? {} : { locateApiUrl }),
    ...(initialIpMatches === undefined ? {} : { initialIpMatches }),
    onToast: showToast,
  });

  const activeMap = useMemo(
    () =>
      snapshot.maps.find((m) => m.id === snapshot.activeMapId) ??
      snapshot.maps[0],
    [snapshot.activeMapId, snapshot.maps],
  );

  const handleToggleTab = useCallback((tab: InspectorTab) => {
    setOpenTab((prev) => (prev === tab ? null : tab));
  }, []);

  const handleSwitchMap = useCallback(
    (mapId: string) => {
      runEngineAction(
        `Couldn't switch to ${getStormWorldMeta(mapId).label}`,
        async () => {
          const switched = await engine.switchMap(mapId, true);
          if (switched) {
            const meta = getStormWorldMeta(mapId);
            showToast(`Switched to ${meta.label}`);
          }
        },
      );
    },
    [engine, runEngineAction, showToast],
  );

  const handleFollowPlayer = useCallback(
    (player: OnlinePlayer) => {
      runEngineAction(`Couldn't follow ${player.name}`, async () => {
        const ok = await engine.followPlayer(player.uuid);
        if (ok) {
          autoLocate.dismissBanner();
          showToast(`Following ${player.name}`);
        } else {
          showToast(`${player.name} is no longer online`);
        }
      });
    },
    [autoLocate, engine, runEngineAction, showToast],
  );

  const handleSelectSearchResult = useCallback(
    (result: SearchResult) => {
      if (result.kind === "player") {
        runEngineAction(`Couldn't follow ${result.label}`, async () => {
          const ok = await engine.followPlayer(result.playerUuid);
          showToast(
            ok
              ? `Following ${result.label}`
              : `${result.label} is no longer online`,
          );
        });
        return;
      }
      runEngineAction(`Couldn't jump to ${result.label}`, async () => {
        await engine.flyTo(result.x, result.y, result.z, 150);
        showToast(
          result.kind === "coords"
            ? `Jumped to X ${String(result.x)}, Z ${String(result.z)}`
            : `Centered on ${result.label}`,
        );
      });
    },
    [engine, runEngineAction, showToast],
  );

  const handleFlyToMarker = useCallback(
    (marker: MarkerItem) => {
      runEngineAction(`Couldn't center on ${marker.label}`, async () => {
        await engine.flyTo(
          marker.position.x,
          marker.position.y,
          marker.position.z,
          140,
        );
        showToast(`Centered on ${marker.label}`);
      });
    },
    [engine, runEngineAction, showToast],
  );

  const handleLocateMe = useCallback(() => {
    runEngineAction("Couldn't locate you", async () => {
      const outcome = await autoLocate.locateOrToggleFollow();
      if (outcome === "needs-identity") {
        setOpenTab("players");
        showToast("Pick yourself from Online Players or link your username");
      }
    });
  }, [autoLocate, runEngineAction, showToast]);

  const handleCopyServerIp = useCallback(() => {
    void (async () => {
      const copied = await copyText("ts-mc.net");
      document.dispatchEvent(
        new CustomEvent("storm:server-address-copied", {
          detail: { edition: "java", field: "address", surface: "livemap" },
        }),
      );
      showToast(
        copied ? "Copied Server IP: ts-mc.net" : "Server IP: ts-mc.net",
      );
    })();
  }, [showToast]);

  const handleCopyPermalink = useCallback(() => {
    void (async () => {
      const link = engine.getPermalink();
      const copied = await copyText(link);
      showToast(copied ? "Copied share link" : "Share link ready in URL bar");
    })();
  }, [engine, showToast]);

  const handleCopyCoords = useCallback(
    (coordsText: string) => {
      void (async () => {
        const copied = await copyText(coordsText);
        showToast(copied ? `Copied ${coordsText}` : coordsText);
      })();
    },
    [showToast],
  );

  const handleScreenshot = useCallback(() => {
    void (async () => {
      const ok = await engine.takeScreenshot();
      showToast(ok ? "Saved map screenshot" : "Map renderer not ready yet");
    })();
  }, [engine, showToast]);

  const handleToggleFullscreen = useCallback(() => {
    void (async () => {
      try {
        await (document.fullscreenElement === null
          ? document.documentElement.requestFullscreen()
          : document.exitFullscreen());
      } catch {
        showToast("Fullscreen unavailable in this browser");
      }
    })();
  }, [showToast]);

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
          forumViewer={forumViewer}
          themeState={themeState}
          displayPanelOpen={openTab === "display"}
          searchInputRef={searchInputRef}
          onSwitchMap={handleSwitchMap}
          onToggleDisplayPanel={() => {
            handleToggleTab("display");
          }}
          onSelectSearchResult={handleSelectSearchResult}
          onCopyServerIp={handleCopyServerIp}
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
              onStopFollowing={() => {
                engine.stopFollowing();
                autoLocate.dismissBanner();
                showToast("Stopped following");
              }}
              onFollowPlayer={handleFollowPlayer}
              onNotMe={autoLocate.clearNotMe}
              onChooseDisambiguated={(player) => {
                runEngineAction(`Couldn't follow ${player.name}`, () =>
                  autoLocate.chooseDisambiguatedPlayer(player),
                );
              }}
              onDismissBanner={autoLocate.dismissBanner}
              onExitFreeFlight={() => {
                engine.setViewMode("perspective");
              }}
            />
          )}
        </LoadingBlock>
      </section>

      <CoordinateHud engine={engine} onCopyCoords={handleCopyCoords} />

      <BottomSpatialDock
        engine={engine}
        activeMap={activeMap}
        activeMapId={snapshot.activeMapId}
        viewMode={snapshot.viewMode}
        players={snapshot.players}
        markerSets={snapshot.markerSets}
        followingPlayerUuid={snapshot.followingPlayerUuid}
        detectedPlayerUuid={autoLocate.detectedPlayer?.uuid ?? null}
        rememberedIdentity={autoLocate.rememberedIdentity}
        openTab={openTab}
        isFullscreen={isFullscreen}
        themeState={themeState}
        renderSettings={snapshot.renderSettings}
        controlsSettings={snapshot.controlsSettings}
        onToggleTab={handleToggleTab}
        onCloseTab={() => {
          setOpenTab(null);
        }}
        onLocateMe={handleLocateMe}
        onSetViewMode={(mode) => {
          engine.setViewMode(mode);
        }}
        onResetNorth={() => {
          engine.resetNorth();
          showToast("Aligned North");
        }}
        onZoomIn={() => {
          engine.zoomBy(0.75);
        }}
        onZoomOut={() => {
          engine.zoomBy(1.33);
        }}
        onResetCamera={() => {
          engine.resetCamera();
          showToast("Camera reset to Spawn");
        }}
        onScreenshot={handleScreenshot}
        onCopyPermalink={handleCopyPermalink}
        onToggleFullscreen={handleToggleFullscreen}
        onFollowPlayer={handleFollowPlayer}
        onStopFollowing={() => {
          engine.stopFollowing();
          showToast("Stopped following");
        }}
        onRememberPlayer={autoLocate.rememberPlayer}
        onToggleMarkerSet={(setId, visible) => {
          engine.toggleMarkerSet(setId, visible);
        }}
        onFlyToMarker={handleFlyToMarker}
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
        onResetAllSettings={() => {
          engine.resetAllSettings();
          showToast("Reset map settings");
        }}
        onCopyServerIp={handleCopyServerIp}
      />

      <ToastRegion message={toastMessage} />
    </div>
  );
}
