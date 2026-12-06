import { Loaded, type Loaded as LoadedValue } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  StormViewerEventDetailSchema,
  type EngineSnapshot,
  type LiveMapEngine,
  type LocateMatch,
  type OnlinePlayer,
  type RememberedIdentity,
  type StormViewer,
} from "#src/engine/bluemap-contract.ts";
import {
  clearRememberedIdentity,
  fetchLocateMe,
  hasExplicitCoordinateHash,
  parseUrlPlayerQuery,
  readRememberedIdentity,
  resolveLocateDecision,
  saveRememberedIdentity,
  type LocateDecision,
} from "#src/engine/player-locator.ts";

export type ViewerLinks = {
  readonly login: string;
  readonly register: string | null;
  readonly account: string;
  readonly logout: string;
};

export type ForumViewerState = {
  readonly viewer: StormViewer;
  readonly links: ViewerLinks;
};

const DEFAULT_VIEWER_LINKS: ViewerLinks = {
  login: "https://ts-mc.net/login/",
  register: "https://ts-mc.net/register/",
  account: "https://ts-mc.net/account/",
  logout: "https://ts-mc.net/logout/",
};

export function useEngineSnapshot(engine: LiveMapEngine): EngineSnapshot {
  return useSyncExternalStore(
    engine.subscribe,
    engine.getSnapshot,
    engine.getSnapshot,
  );
}

export function useForumViewer(): ForumViewerState {
  const [state, setState] = useState<ForumViewerState>({
    viewer: null,
    links: DEFAULT_VIEWER_LINKS,
  });

  useEffect(() => {
    const handleViewer = (event: Event) => {
      if (!("detail" in event)) {
        return;
      }
      const parsed = StormViewerEventDetailSchema.safeParse(event.detail);
      if (!parsed.success) {
        return;
      }
      const links = parsed.data.links;
      setState({
        viewer: parsed.data.viewer,
        links: {
          login: links?.login ?? DEFAULT_VIEWER_LINKS.login,
          register:
            links?.register === undefined
              ? DEFAULT_VIEWER_LINKS.register
              : links.register,
          account: links?.account ?? DEFAULT_VIEWER_LINKS.account,
          logout: links?.logout ?? DEFAULT_VIEWER_LINKS.logout,
        },
      });
    };

    document.addEventListener("storm:viewer-loaded", handleViewer);
    globalThis.addEventListener("storm:viewer-loaded", handleViewer);
    return () => {
      document.removeEventListener("storm:viewer-loaded", handleViewer);
      globalThis.removeEventListener("storm:viewer-loaded", handleViewer);
    };
  }, []);

  return state;
}

export function getLocateApiUrl(): string | null {
  if (typeof document !== "undefined") {
    const root = document.querySelector<HTMLElement>("#storm-theme-root");
    const attr = root?.dataset["stormLocateApi"];
    if (attr !== undefined && attr.trim() !== "") {
      return attr.trim();
    }
  }
  const envUrl = import.meta.env["VITE_STORM_LOCATE_API"];
  return typeof envUrl === "string" && envUrl.trim() !== ""
    ? envUrl.trim()
    : "https://stats.ts-mc.net/api/v1/livemap/locate-me";
}

export type AutoLocateController = {
  readonly decision: LocateDecision;
  readonly detectedPlayer: OnlinePlayer | null;
  readonly disambiguationPlayers: readonly OnlinePlayer[];
  readonly centeredPlayer: OnlinePlayer | null;
  readonly rememberedIdentity: RememberedIdentity | null;
  readonly locateQueryState: LoadedValue<readonly LocateMatch[]>;
  readonly rememberPlayer: (player: {
    readonly uuid?: string;
    readonly name: string;
  }) => void;
  readonly clearNotMe: () => void;
  readonly dismissBanner: () => void;
  readonly chooseDisambiguatedPlayer: (player: OnlinePlayer) => Promise<void>;
  readonly locateOrToggleFollow: () => Promise<
    "followed" | "stopped" | "needs-identity"
  >;
};

export function useAutoLocate(options: {
  readonly engine: LiveMapEngine;
  readonly snapshot: EngineSnapshot;
  readonly forumUsername: string | null;
  readonly locateApiUrl?: string | null;
  readonly initialIpMatches?: readonly LocateMatch[];
  readonly onToast: (message: string) => void;
}): AutoLocateController {
  const {
    engine,
    snapshot,
    forumUsername,
    locateApiUrl,
    initialIpMatches,
    onToast,
  } = options;

  const [remembered, setRemembered] = useState<RememberedIdentity | null>(() =>
    readRememberedIdentity(),
  );
  const [optedOut, setOptedOut] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [centeredPlayer, setCenteredPlayer] = useState<OnlinePlayer | null>(
    null,
  );
  const appliedAutoActionRef = useRef<string | null>(null);

  const urlQuery = useMemo(
    () =>
      typeof window === "undefined"
        ? null
        : parseUrlPlayerQuery(globalThis.location.search),
    [],
  );
  const hasCoordHash = useMemo(
    () =>
      typeof window !== "undefined" &&
      hasExplicitCoordinateHash(globalThis.location.hash),
    [],
  );

  const resolvedApiUrl =
    locateApiUrl === undefined ? getLocateApiUrl() : locateApiUrl;
  const shouldFetchIp =
    initialIpMatches === undefined &&
    resolvedApiUrl !== null &&
    resolvedApiUrl !== "" &&
    !optedOut &&
    snapshot.ready &&
    snapshot.players.length > 0;

  const locateQuery = useQuery({
    queryKey: ["storm-livemap", "locate-me", resolvedApiUrl],
    enabled: shouldFetchIp,
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => {
      return resolvedApiUrl === null
        ? Promise.resolve<readonly LocateMatch[]>([])
        : fetchLocateMe(resolvedApiUrl, signal);
    },
  });

  const locateQueryState: LoadedValue<readonly LocateMatch[]> =
    initialIpMatches === undefined
      ? shouldFetchIp
        ? Loaded.fromQuery(locateQuery)
        : Loaded.done([])
      : Loaded.done(initialIpMatches);

  const ipMatches = Loaded.getOrElse(locateQueryState, []);

  const decision = useMemo(
    () =>
      resolveLocateDecision({
        onlinePlayers: snapshot.players,
        urlQuery,
        remembered,
        forumUsername,
        ipMatches,
        hasCoordinateHash: hasCoordHash,
        optedOut,
      }),
    [
      snapshot.players,
      urlQuery,
      remembered,
      forumUsername,
      ipMatches,
      hasCoordHash,
      optedOut,
    ],
  );

  // Execute automatic center or follow at most once per matched player.
  useEffect(() => {
    if (!snapshot.ready || decision.kind !== "matched") {
      return;
    }
    const actionKey = `${decision.tier}:${decision.player.uuid}:${decision.action}`;
    if (appliedAutoActionRef.current === actionKey) {
      return;
    }
    appliedAutoActionRef.current = actionKey;

    if (decision.action === "indicator-only") {
      return;
    }

    const player = decision.player;
    void (async () => {
      if (decision.action === "follow") {
        await engine.followPlayer(player.uuid);
        return;
      }
      if (player.mapId !== null && player.mapId !== snapshot.activeMapId) {
        await engine.switchMap(player.mapId, false);
      }
      await engine.flyTo(
        player.position.x,
        player.position.y,
        player.position.z,
        150,
      );
      setCenteredPlayer(player);
      setBannerDismissed(false);
    })();
  }, [decision, engine, snapshot.activeMapId, snapshot.ready]);

  const detectedPlayer = decision.kind === "matched" ? decision.player : null;
  const disambiguationPlayers =
    !bannerDismissed && decision.kind === "disambiguate"
      ? decision.players
      : [];

  const rememberPlayer = useCallback(
    (identity: { readonly uuid?: string; readonly name: string }) => {
      const normalized: RememberedIdentity =
        identity.uuid === undefined
          ? { name: identity.name }
          : { uuid: identity.uuid, name: identity.name };
      saveRememberedIdentity(normalized);
      setRemembered(normalized);
      setOptedOut(false);
      onToast(`Remembered ${identity.name}`);
    },
    [onToast],
  );

  const clearNotMe = useCallback(() => {
    clearRememberedIdentity();
    setRemembered(null);
    setOptedOut(true);
    setCenteredPlayer(null);
    setBannerDismissed(true);
    engine.stopFollowing();
    onToast("Cleared auto-locate — click Locate Me anytime to set yourself");
  }, [engine, onToast]);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
    setCenteredPlayer(null);
  }, []);

  const chooseDisambiguatedPlayer = useCallback(
    async (player: OnlinePlayer) => {
      const identity: RememberedIdentity = {
        uuid: player.uuid,
        name: player.name,
      };
      saveRememberedIdentity(identity);
      setRemembered(identity);
      setOptedOut(false);
      setBannerDismissed(true);
      setCenteredPlayer(null);
      await engine.followPlayer(player.uuid);
      onToast(`Following ${player.name}`);
    },
    [engine, onToast],
  );

  const locateOrToggleFollow = useCallback(async (): Promise<
    "followed" | "stopped" | "needs-identity"
  > => {
    if (snapshot.followingPlayerUuid !== null) {
      engine.stopFollowing();
      setBannerDismissed(true);
      setCenteredPlayer(null);
      onToast("Stopped following");
      return "stopped";
    }
    if (detectedPlayer !== null) {
      await engine.followPlayer(detectedPlayer.uuid);
      setCenteredPlayer(null);
      onToast(`Following ${detectedPlayer.name}`);
      return "followed";
    }
    return "needs-identity";
  }, [detectedPlayer, engine, onToast, snapshot.followingPlayerUuid]);

  return {
    decision,
    detectedPlayer,
    disambiguationPlayers,
    centeredPlayer: bannerDismissed ? null : centeredPlayer,
    rememberedIdentity: remembered,
    locateQueryState,
    rememberPlayer,
    clearNotMe,
    dismissBanner,
    chooseDisambiguatedPlayer,
    locateOrToggleFollow,
  };
}
