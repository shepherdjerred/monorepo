import { localLink, type TRPCLink } from "@trpc/client";
import { uiStore } from "#client/app/ui-store.ts";
import { createMemoryRepo } from "#server/memory-repo.ts";
import type { ScytheNotifier } from "#server/notifications.ts";
import type { ScytheRepository } from "#server/repo-types.ts";
import { appRouter, type AppRouter } from "#server/router.ts";
import {
  AssetManifestSchema,
  SessionInfoSchema,
  type AssetManifest,
  type GameSseEvent,
  type SessionInfo,
} from "#shared/contract.ts";

export const IS_STANDALONE =
  import.meta.env.MODE === "standalone" ||
  import.meta.env["VITE_STANDALONE"] === "1";

const SESSION_STORAGE_KEY = "scythe_standalone_session";

const PROCEDURAL_MANIFEST: AssetManifest = {
  mode: "procedural",
  assets: {},
};

const NOOP_NOTIFIER: ScytheNotifier = {
  notify: () => Promise.resolve(),
};

let standaloneRepo: ScytheRepository | null = null;
let fallbackSession: SessionInfo | null = null;
let standaloneManifestPromise: Promise<AssetManifest> | null = null;

function getStandaloneRepo(): ScytheRepository {
  standaloneRepo ??= createMemoryRepo();
  return standaloneRepo;
}

function getStandaloneSession(): SessionInfo {
  try {
    const raw = globalThis.localStorage.getItem(SESSION_STORAGE_KEY);
    if (raw !== null) {
      const parsed = SessionInfoSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  fallbackSession ??= {
    playerId: crypto.randomUUID(),
    displayName: "Commander",
  };
  saveStandaloneSession(fallbackSession);
  return fallbackSession;
}

function saveStandaloneSession(nextSession: SessionInfo): void {
  fallbackSession = nextSession;
  try {
    globalThis.localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify(nextSession),
    );
  } catch {
    // Ignore storage write errors in restricted contexts.
  }
}

export function fetchStandaloneAssetManifest(): Promise<AssetManifest> {
  standaloneManifestPromise ??= (async (): Promise<AssetManifest> => {
    try {
      const response = await fetch("./game-assets/manifest.json");
      if (!response.ok) {
        return PROCEDURAL_MANIFEST;
      }
      const payload: unknown = await response.json();
      const parsed = AssetManifestSchema.safeParse(payload);
      return parsed.success ? parsed.data : PROCEDURAL_MANIFEST;
    } catch {
      return PROCEDURAL_MANIFEST;
    }
  })();
  return standaloneManifestPromise;
}

export function createStandaloneTrpcLink(): TRPCLink<AppRouter> {
  return localLink({
    router: appRouter,
    createContext: () =>
      Promise.resolve({
        repo: getStandaloneRepo(),
        loadManifest: fetchStandaloneAssetManifest,
        notifier: NOOP_NOTIFIER,
        session: getStandaloneSession(),
        hotseatSeatOverride: uiStore.getSnapshot().context.hotseatSeatIndex,
        setSessionCookie: saveStandaloneSession,
      }),
  });
}

export function subscribeStandaloneGame(
  gameId: string,
  listener: (event: GameSseEvent) => void,
): () => void {
  return getStandaloneRepo().sseHub.subscribe(gameId, listener);
}
