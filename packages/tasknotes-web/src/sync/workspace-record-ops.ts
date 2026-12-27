import type { SyncCommand } from "@shepherdjerred/facet-protocol";
import { reportFailedRequest } from "./failed-requests.ts";
import {
  discardOutboxDraftWithAttachments,
  retryOutboxDraft,
} from "./rejected-changes.ts";
import {
  clearSession,
  type SavedSession,
  type VerifiedSession,
} from "./session.ts";
import {
  isOfflineBrowser,
  isRetryableSyncError,
  type SyncScheduler,
} from "./sync-scheduler.ts";
import { SyncHttpError, type SyncFetch } from "./sync.ts";
import { loadAttachment } from "./workspace-attachments.ts";
import {
  establishConnection,
  inspectSavedStartup,
  type ConnectionInput,
} from "./workspace-connect.ts";
import {
  errorMessage,
  LOGOUT_KEY,
  resolveMappedKey,
  syncCompletion,
  syncFailureSnapshot,
  type WorkspaceProfile,
  type WorkspaceSnapshot,
} from "./workspace-state.ts";
import type { WorkspaceRecord, WorkspaceStorage } from "./workspace-storage.ts";
import {
  appendEntries,
  remapQueued,
  type PendingCommand,
} from "./workspace-sync.ts";
import {
  deleteWorkspaceDraft,
  prepareOutboxEntries,
  readWorkspaceDraft,
  runLockedSync,
  type BrowserSessionStores,
  type WorkspaceLock,
} from "./workspace-transport.ts";

export type Receipt = { uuid: string; tempId?: string };

export async function readRequiredRecord(
  storage: WorkspaceStorage,
  key: string,
): Promise<WorkspaceRecord> {
  const record = await storage.read(key);
  if (record === undefined) {
    throw new Error("This workspace is no longer stored on this browser.");
  }
  return record;
}

export async function updateActiveRecord(input: {
  storage: WorkspaceStorage;
  profile: WorkspaceProfile;
  currentProfileKey: () => string | undefined;
  update: (record: WorkspaceRecord) => WorkspaceRecord;
  refreshFromDisk: () => Promise<void>;
  notifyOtherTabs: () => void;
}): Promise<void> {
  const { storage, profile, currentProfileKey, update } = input;
  await storage.update([profile.key], (records) => {
    if (currentProfileKey() !== profile.key) {
      throw new Error("The active workspace changed.");
    }
    const record = records.get(profile.key);
    if (record === undefined) {
      throw new Error("This workspace is no longer stored on this browser.");
    }
    records.set(profile.key, update(record));
  });
  await input.refreshFromDisk();
  input.notifyOtherTabs();
}

export async function enqueueWorkspaceEntries(input: {
  storage: WorkspaceStorage;
  profile: WorkspaceProfile;
  inputs: readonly PendingCommand[];
  updateRecord: (
    profile: WorkspaceProfile,
    update: (record: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
}): Promise<Receipt[]> {
  const prepared = await prepareOutboxEntries(
    input.profile.key,
    input.inputs,
    input.storage,
    new Date().toISOString(),
  );
  await input.updateRecord(input.profile, (record) =>
    appendEntries(
      record,
      prepared.map((entry) => ({
        ...entry,
        queued: remapQueued(entry.queued, record.tempIdMapping),
      })),
    ),
  );
  return prepared.map(({ queued }) => ({
    uuid: queued.uuid,
    ...(queued.temp_id === undefined ? {} : { tempId: queued.temp_id }),
  }));
}

type DraftContext = {
  storage: WorkspaceStorage;
  profile: WorkspaceProfile;
  tempIdMapping: Readonly<Record<string, string>>;
};

export const mappedDraftOps = {
  read: (ctx: DraftContext, key: string): Promise<unknown> =>
    readWorkspaceDraft(
      ctx.storage,
      ctx.profile.key,
      key,
      resolveMappedKey(ctx.tempIdMapping, key),
    ),
  write: (ctx: DraftContext, key: string, value: unknown): Promise<void> =>
    ctx.storage.writeDraft(
      ctx.profile.key,
      resolveMappedKey(ctx.tempIdMapping, key),
      value,
    ),
  clear: (ctx: DraftContext, key: string): Promise<void> =>
    deleteWorkspaceDraft(
      ctx.storage,
      ctx.profile.key,
      key,
      resolveMappedKey(ctx.tempIdMapping, key),
    ),
};

export function retryRejectedEntry(
  profile: WorkspaceProfile,
  uuid: string,
  replacement: SyncCommand | undefined,
  updateRecord: (
    profile: WorkspaceProfile,
    update: (record: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>,
): Promise<void> {
  return updateRecord(profile, (record) =>
    retryOutboxDraft(record, uuid, replacement),
  );
}

export async function removeRejectedEntry(input: {
  storage: WorkspaceStorage;
  profile: WorkspaceProfile;
  uuid: string;
  updateRecord: (
    profile: WorkspaceProfile,
    update: (record: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
}): Promise<void> {
  let dropped: string[] = [];
  await input.updateRecord(input.profile, (record) => {
    const result = discardOutboxDraftWithAttachments(record, input.uuid);
    dropped = result.droppedAttachmentCommentIds;
    return result.record;
  });
  if (dropped.length > 0) {
    await input.storage.deleteAttachments(input.profile.key, dropped);
  }
}

export async function readWorkspaceAttachment(input: {
  storage: WorkspaceStorage;
  profile: WorkspaceProfile;
  taskId: string;
  commentId: string;
  session: VerifiedSession | null;
  fetchImpl?: SyncFetch | undefined;
  signal: AbortSignal;
}): Promise<Blob> {
  const record = await readRequiredRecord(input.storage, input.profile.key);
  input.signal.throwIfAborted();
  return await loadAttachment(input.taskId, input.commentId, {
    workspaceKey: input.profile.key,
    record,
    storage: input.storage,
    session: input.session,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
  });
}

export async function runEngineStartup(input: {
  stores: BrowserSessionStores;
  storage: WorkspaceStorage;
  pageOrigin: string;
  localModeKey: string;
  onReady: (
    key: string,
    session: VerifiedSession,
    record: WorkspaceRecord,
  ) => void;
  onConnect: (session: SavedSession) => Promise<void>;
  onStartLocal: () => Promise<void>;
  onSetup: (error?: string) => void;
}): Promise<void> {
  try {
    const startup = await inspectSavedStartup({
      stores: input.stores,
      storage: input.storage,
      pageOrigin: input.pageOrigin,
      localModeKey: input.localModeKey,
    });
    switch (startup.kind) {
      case "ready": {
        const record = await readRequiredRecord(input.storage, startup.key);
        input.onReady(startup.key, startup.session, record);
        break;
      }
      case "connect": {
        await input.onConnect(startup.session);
        break;
      }
      case "local": {
        await input.onStartLocal();
        break;
      }
      case "setup": {
        input.onSetup();
        break;
      }
    }
  } catch (error) {
    if (error instanceof SyncHttpError && error.status === 401) {
      clearSession(input.stores);
    }
    reportFailedRequest(error, { kind: "sync", key: "startup" });
    input.onSetup(errorMessage(error));
  }
}

export async function connectWorkspaceSession(input: {
  connection: ConnectionInput;
  attachLocal: boolean;
  stores: BrowserSessionStores;
  storage: WorkspaceStorage;
  pageOrigin: string;
  localModeKey: string;
  fetchImpl?: SyncFetch | undefined;
  lock: WorkspaceLock;
  signal: AbortSignal;
  onStatus: (changes: Partial<WorkspaceSnapshot>) => void;
  onConnected: (
    key: string,
    session: VerifiedSession,
    record: WorkspaceRecord,
  ) => void;
}): Promise<void> {
  input.onStatus({ syncStatus: "syncing", error: null });
  try {
    const { key, session } = await establishConnection(
      input.connection,
      input.attachLocal,
      {
        stores: input.stores,
        storage: input.storage,
        pageOrigin: input.pageOrigin,
        fetchImpl: input.fetchImpl,
        lock: input.lock,
        signal: input.signal,
      },
    );
    const record = await readRequiredRecord(input.storage, key);
    input.signal.throwIfAborted();
    input.stores.local.removeItem(input.localModeKey);
    input.onConnected(key, session, record);
  } catch (error) {
    if (!input.signal.aborted) {
      input.onStatus({ syncStatus: "error", error: errorMessage(error) });
    }
    throw error;
  }
}

export async function runEngineSyncCycle(input: {
  lock: WorkspaceLock;
  storage: WorkspaceStorage;
  stores: BrowserSessionStores;
  scheduler: SyncScheduler;
  profile: Extract<WorkspaceProfile, { kind: "connected" }>;
  session: VerifiedSession;
  principalVerified: boolean;
  canWrite: boolean;
  signal: AbortSignal;
  fetchImpl?: SyncFetch | undefined;
  getSnapshot: () => WorkspaceSnapshot;
  setSnapshot: (changes: Partial<WorkspaceSnapshot>) => void;
  updateRecord: (
    profile: Extract<WorkspaceProfile, { kind: "connected" }>,
    reconcile: (current: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
  onVerified: (
    profile: Extract<WorkspaceProfile, { kind: "connected" }>,
    session: VerifiedSession,
    record: WorkspaceRecord,
  ) => void;
  onUnauthorized: (error: unknown) => void;
}): Promise<void> {
  input.setSnapshot({ syncStatus: "syncing", error: null });
  try {
    await runLockedSync({
      lock: input.lock,
      storage: input.storage,
      stores: input.stores,
      profile: input.profile,
      session: input.session,
      principalVerified: input.principalVerified,
      canWrite: input.canWrite,
      signal: input.signal,
      fetchImpl: input.fetchImpl,
      readRecord: (key) => readRequiredRecord(input.storage, key),
      updateRecord: input.updateRecord,
      onVerified: input.onVerified,
    });
    if (!input.signal.aborted) {
      input.scheduler.resetBackoff();
      input.setSnapshot(syncCompletion(input.getSnapshot()));
      input.scheduler.updatePoll();
    }
  } catch (error) {
    if (input.signal.aborted) return;
    if (error instanceof SyncHttpError && error.status === 401) {
      input.onUnauthorized(error);
      return;
    }
    reportFailedRequest(error, { kind: "sync", key: "cycle" });
    input.setSnapshot(
      syncFailureSnapshot(
        error instanceof TypeError || isOfflineBrowser(),
        error,
      ),
    );
    if (isRetryableSyncError(error)) input.scheduler.scheduleRetry();
    else input.scheduler.resetBackoff();
  }
}

export function clearWorkspaceSessionStores(
  stores: BrowserSessionStores,
  localModeKey: string,
): void {
  clearSession(stores);
  stores.local.removeItem(localModeKey);
}

export function markWorkspaceSignedOut(
  stores: BrowserSessionStores,
  profile: WorkspaceProfile | null,
): void {
  if (profile?.kind === "connected") {
    stores.local.setItem(LOGOUT_KEY + profile.key, crypto.randomUUID());
  }
}

export function isLogoutStorageEvent(
  profile: WorkspaceProfile | null,
  session: VerifiedSession | null,
  key: string | null,
  newValue: string | null,
): boolean {
  return (
    profile?.kind === "connected" &&
    key === LOGOUT_KEY + profile.key &&
    newValue !== session?.logoutEpoch
  );
}
