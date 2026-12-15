import {
  clearSession,
  connectionOrigin,
  loadSession,
  saveSession,
  verifyPrincipal,
  type SavedSession,
  type VerifiedSession,
} from "./session.ts";
import type { SyncFetch } from "./sync.ts";
import { connectedKey, LOGOUT_KEY } from "./workspace-state.ts";
import {
  createWorkspace,
  LOCAL_WORKSPACE_KEY,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import {
  attachLocalEntriesWithCleanup,
  reconcileBatch,
} from "./workspace-sync.ts";
import {
  requestWorkspaceSync,
  type BrowserSessionStores,
  type WorkspaceLock,
} from "./workspace-transport.ts";

export type ConnectionInput = {
  token: string;
  remember: boolean;
  origin?: string;
};

type ConnectEnvironment = {
  storage: WorkspaceStorage;
  stores: BrowserSessionStores;
  pageOrigin: string;
  fetchImpl?: SyncFetch | undefined;
  lock: WorkspaceLock;
  signal: AbortSignal;
};

export async function establishConnection(
  input: ConnectionInput,
  attachLocal: boolean,
  environment: ConnectEnvironment,
): Promise<{ key: string; session: VerifiedSession }> {
  const { storage, stores, pageOrigin, fetchImpl, lock, signal } = environment;
  const origin = connectionOrigin(input.origin ?? "", pageOrigin);
  const token = input.token.trim();
  const principal = await verifyPrincipal({ origin, token, fetchImpl, signal });
  if (attachLocal && !principal.scopes.includes("write")) {
    throw new Error(
      "Connecting local changes requires a token with write access.",
    );
  }
  const key = connectedKey(origin, principal.user_id, pageOrigin);
  const session: VerifiedSession = {
    origin,
    token,
    remember: input.remember,
    principal,
    logoutEpoch: stores.local.getItem(LOGOUT_KEY + key) ?? "",
  };
  await lock(key, async () => {
    signal.throwIfAborted();
    const response = await requestWorkspaceSync(session, [], {
      signal,
      fetchImpl,
    });
    if (!response.full_sync)
      throw new Error("Facet could not load the connected workspace.");
    signal.throwIfAborted();
    const previous = loadSession(stores);
    saveSession(stores, session);
    const attachState: {
      attachedLocal: boolean;
      droppedAttachmentCommentIds: string[];
    } = {
      attachedLocal: false,
      droppedAttachmentCommentIds: [],
    };
    try {
      const keys = attachLocal ? [key, LOCAL_WORKSPACE_KEY] : [key];
      await storage.update(keys, (records) => {
        signal.throwIfAborted();
        const initial = records.get(key) ?? createWorkspace();
        const connected = reconcileBatch(initial, {
          sent: [],
          response,
          resources: response,
          now: new Date().toISOString(),
        });
        const local = attachLocal
          ? records.get(LOCAL_WORKSPACE_KEY)
          : undefined;
        if (local === undefined) {
          records.set(key, connected);
          return;
        }
        attachState.attachedLocal = true;
        const attached = attachLocalEntriesWithCleanup(local, connected);
        attachState.droppedAttachmentCommentIds =
          attached.droppedAttachmentCommentIds;
        records.set(key, attached.record);
      });
      if (attachState.attachedLocal) {
        if (attachState.droppedAttachmentCommentIds.length > 0) {
          await storage.deleteAttachments(
            LOCAL_WORKSPACE_KEY,
            attachState.droppedAttachmentCommentIds,
          );
        }
        await storage.moveDrafts(LOCAL_WORKSPACE_KEY, key);
        await storage.moveAttachments(LOCAL_WORKSPACE_KEY, key);
        await storage.update([LOCAL_WORKSPACE_KEY], (records) => {
          signal.throwIfAborted();
          records.delete(LOCAL_WORKSPACE_KEY);
        });
      } else if (attachLocal) {
        await storage.moveDrafts(LOCAL_WORKSPACE_KEY, key);
        await storage.moveAttachments(LOCAL_WORKSPACE_KEY, key);
      }
    } catch (error) {
      if (!signal.aborted) restoreSession(stores, previous);
      throw error;
    }
  });
  return { key, session };
}

function restoreSession(
  stores: BrowserSessionStores,
  prior: SavedSession | null,
): void {
  if (prior === null) clearSession(stores);
  else saveSession(stores, prior);
}

export type RestoredSession =
  | { kind: "ready"; key: string; session: VerifiedSession }
  | { kind: "connect"; session: SavedSession }
  | { kind: "local" }
  | { kind: "setup" };

export async function initializeLocalWorkspace(
  storage: WorkspaceStorage,
  stores: BrowserSessionStores,
  localModeKey: string,
  signal: AbortSignal,
): Promise<void> {
  await storage.update([LOCAL_WORKSPACE_KEY], (records) => {
    signal.throwIfAborted();
    if (!records.has(LOCAL_WORKSPACE_KEY)) {
      records.set(LOCAL_WORKSPACE_KEY, createWorkspace(true));
    }
  });
  signal.throwIfAborted();
  clearSession(stores);
  stores.local.setItem(localModeKey, "1");
}

export async function inspectSavedStartup(input: {
  stores: BrowserSessionStores;
  storage: WorkspaceStorage;
  pageOrigin: string;
  localModeKey: string;
}): Promise<RestoredSession> {
  const { stores, storage, pageOrigin, localModeKey } = input;
  const saved = loadSession(stores);
  if (saved !== null) {
    const origin = connectionOrigin(saved.origin, pageOrigin);
    if (saved.principal !== undefined) {
      const key = connectedKey(origin, saved.principal.user_id, pageOrigin);
      if (
        (saved.logoutEpoch ?? "") !==
        (stores.local.getItem(LOGOUT_KEY + key) ?? "")
      ) {
        clearSession(stores);
        return { kind: "setup" };
      }
      const record = await storage.read(key);
      if (
        (saved.logoutEpoch ?? "") !==
        (stores.local.getItem(LOGOUT_KEY + key) ?? "")
      ) {
        clearSession(stores);
        return { kind: "setup" };
      }
      if (record !== undefined) {
        return {
          kind: "ready",
          key,
          session: { ...saved, origin, principal: saved.principal },
        };
      }
    }
    return { kind: "connect", session: { ...saved, origin } };
  }
  return stores.local.getItem(localModeKey) === "1"
    ? { kind: "local" }
    : { kind: "setup" };
}
