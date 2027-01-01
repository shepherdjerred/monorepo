// Everything a LiveMap interface does that is not layout: toasts, the shared
// actions behind its buttons, auto-locate, and the page's keyboard shortcuts.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { keepKeysInTextField } from "#src/engine/livemap-controls.ts";
import type {
  LiveMapEngine,
  LocateMatch,
  MarkerItem,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";
import {
  reportEngineFailure,
  useAutoLocate,
  useEngineSnapshot,
  useForumViewer,
} from "#src/engine/use-livemap.ts";
import type { SearchResult } from "#src/worlds/search.ts";
import { getStormWorldMeta } from "#src/worlds/storm-worlds.ts";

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

/** What opens search, which is a text field or stands in for one. */
export type SearchTarget = Pick<HTMLInputElement, "focus" | "select">;

/** `/` and Ctrl/Cmd+K focus search; Escape closes whatever is open. */
export function useLiveMapShortcuts({
  searchInputRef,
  onEscape,
}: {
  readonly searchInputRef: RefObject<SearchTarget | null>;
  readonly onEscape: () => void;
}): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const inEditable = keepKeysInTextField(event);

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
        onEscape();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onEscape, searchInputRef]);
}

// One toast at a time, shared by every action and by BlueMap's own alerts.
function useToasts(engine: LiveMapEngine) {
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  return { toastMessage, showToast, runEngineAction };
}

// Copying, pictures and fullscreen: the actions that leave the map alone.
function useShareActions(
  engine: LiveMapEngine,
  showToast: (message: string) => void,
) {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement !== null);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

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

  return {
    isFullscreen,
    copyServerIp: handleCopyServerIp,
    copyPermalink: handleCopyPermalink,
    copyCoords: handleCopyCoords,
    screenshot: handleScreenshot,
    toggleFullscreen: handleToggleFullscreen,
  };
}

export function useLiveMapActions({
  engine,
  locateApiUrl,
  initialIpMatches,
  onNeedsIdentity,
}: {
  readonly engine: LiveMapEngine;
  readonly locateApiUrl?: string | null;
  readonly initialIpMatches?: readonly LocateMatch[];
  /** "Locate Me" could not tell who the viewer is; ask them. */
  readonly onNeedsIdentity: () => void;
}) {
  const snapshot = useEngineSnapshot(engine);
  const forumViewer = useForumViewer();
  const { toastMessage, showToast, runEngineAction } = useToasts(engine);
  const share = useShareActions(engine, showToast);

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
    (
      marker: MarkerItem,
      {
        distance = 140,
        quiet = false,
      }: { distance?: number; quiet?: boolean } = {},
    ) => {
      runEngineAction(`Couldn't center on ${marker.label}`, async () => {
        await engine.flyTo(
          marker.position.x,
          marker.position.y,
          marker.position.z,
          distance,
        );
        if (!quiet) {
          showToast(`Centered on ${marker.label}`);
        }
      });
    },
    [engine, runEngineAction, showToast],
  );

  const handleLocateMe = useCallback(() => {
    runEngineAction("Couldn't locate you", async () => {
      const outcome = await autoLocate.locateOrToggleFollow();
      if (outcome === "needs-identity") {
        onNeedsIdentity();
        showToast("Link your username to locate yourself");
      }
    });
  }, [autoLocate, onNeedsIdentity, runEngineAction, showToast]);

  const stopFollowing = useCallback(() => {
    engine.stopFollowing();
    showToast("Stopped following");
  }, [engine, showToast]);

  const stopFollowingFromBanner = useCallback(() => {
    engine.stopFollowing();
    autoLocate.dismissBanner();
    showToast("Stopped following");
  }, [autoLocate, engine, showToast]);

  const chooseDisambiguatedPlayer = useCallback(
    (player: OnlinePlayer) => {
      runEngineAction(`Couldn't follow ${player.name}`, () =>
        autoLocate.chooseDisambiguatedPlayer(player),
      );
    },
    [autoLocate, runEngineAction],
  );

  const resetNorth = useCallback(() => {
    engine.resetNorth();
    showToast("Aligned North");
  }, [engine, showToast]);

  const resetCamera = useCallback(() => {
    engine.resetCamera();
    showToast("Camera reset to Spawn");
  }, [engine, showToast]);

  const zoomIn = useCallback(() => {
    engine.zoomBy(0.75);
  }, [engine]);

  const zoomOut = useCallback(() => {
    engine.zoomBy(1.33);
  }, [engine]);

  const resetAllSettings = useCallback(() => {
    engine.resetAllSettings();
    showToast("Reset map settings");
  }, [engine, showToast]);

  return {
    snapshot,
    forumViewer,
    autoLocate,
    activeMap,
    toastMessage,
    ...share,
    switchMap: handleSwitchMap,
    followPlayer: handleFollowPlayer,
    selectSearchResult: handleSelectSearchResult,
    flyToMarker: handleFlyToMarker,
    locateMe: handleLocateMe,
    stopFollowing,
    stopFollowingFromBanner,
    chooseDisambiguatedPlayer,
    resetNorth,
    resetCamera,
    zoomIn,
    zoomOut,
    resetAllSettings,
  };
}

export type LiveMapActions = ReturnType<typeof useLiveMapActions>;
