import type { QueuedCommand } from "@shepherdjerred/facet-protocol";
import {
  saveSession,
  syncEndpoint,
  verifyPrincipal,
  type KeyValueStore,
  type SavedSession,
  type VerifiedSession,
} from "./session.ts";
import {
  commandFailure,
  postSync,
  SyncHttpError,
  type SyncFetch,
} from "./sync.ts";
import {
  stripEntryAttachment,
  type OutboxEntry,
  type WorkspaceRecord,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import {
  activeBatchEntries,
  newEntry,
  reconcileBatch,
  syncedAttachmentCommentIds,
  type PendingCommand,
} from "./workspace-sync.ts";

export type BrowserSessionStores = {
  local: KeyValueStore;
  session: KeyValueStore;
};
export type WorkspaceLock = (
  name: string,
  action: () => Promise<void>,
) => Promise<void>;

type SyncTransport = {
  signal: AbortSignal;
  fetchImpl?: SyncFetch | undefined;
  syncToken?: string | undefined;
};

export function requestWorkspaceSync(
  session: SavedSession,
  commands: QueuedCommand[],
  transport: SyncTransport,
) {
  return postSync({
    endpoint: syncEndpoint(session.origin),
    token: session.token,
    commands,
    ...transport,
  });
}

type SyncWorkspace = {
  read: () => Promise<WorkspaceRecord>;
  update: (
    reconcile: (current: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
  readAttachment: (commentId: string) => Promise<string | undefined>;
  deleteAttachments: (commentIds: readonly string[]) => Promise<void>;
  remapDrafts: (mapping: Record<string, string>) => Promise<void>;
  canWrite: boolean;
};

async function hydrateBatchCommands(
  entries: readonly OutboxEntry[],
  readAttachment: (commentId: string) => Promise<string | undefined>,
): Promise<QueuedCommand[]> {
  const hydrated: QueuedCommand[] = [];
  for (const entry of entries) {
    const { command } = entry.queued;
    if (
      command.type === "TaskUpdate" &&
      command.args.append_comment !== undefined &&
      command.args.append_comment.attachment_base64 === undefined &&
      entry.attachmentCommentId !== undefined
    ) {
      const base64 = await readAttachment(entry.attachmentCommentId);
      if (base64 !== undefined) {
        hydrated.push({
          ...entry.queued,
          command: {
            ...command,
            args: {
              ...command.args,
              append_comment: {
                ...command.args.append_comment,
                attachment_base64: base64,
              },
            },
          },
        });
        continue;
      }
    }
    hydrated.push(entry.queued);
  }
  return hydrated;
}

export async function flushWorkspace(
  session: SavedSession,
  workspace: SyncWorkspace,
  transport: SyncTransport,
): Promise<void> {
  let pulled = false;
  while (!transport.signal.aborted) {
    const record = await workspace.read();
    const batchEntries = workspace.canWrite ? activeBatchEntries(record) : [];
    if (pulled && batchEntries.length === 0) return;
    const sent = await hydrateBatchCommands(
      batchEntries,
      workspace.readAttachment,
    );
    const response = await requestWorkspaceSync(session, sent, {
      ...transport,
      syncToken: record.base.syncToken,
    });
    const resources =
      response.full_sync || commandFailure(response) === undefined
        ? response
        : await requestWorkspaceSync(session, [], transport);
    transport.signal.throwIfAborted();
    const now = new Date().toISOString();
    let uploadedCommentIds: string[] = [];
    await workspace.update((current) => {
      uploadedCommentIds = syncedAttachmentCommentIds(current, sent, response);
      return reconcileBatch(current, { sent, response, resources, now });
    });
    if (Object.keys(response.temp_id_mapping).length > 0) {
      await workspace.remapDrafts(response.temp_id_mapping);
    }
    if (uploadedCommentIds.length > 0) {
      await workspace.deleteAttachments(uploadedCommentIds);
    }
    pulled = true;
  }
}

export async function syncWithPrincipalFallback<TProfile>(input: {
  principalVerified: boolean;
  profile: TProfile;
  session: SavedSession;
  verify: (
    profile: TProfile,
    session: SavedSession,
  ) => Promise<{ profile: TProfile; session: SavedSession }>;
  flush: (profile: TProfile, session: SavedSession) => Promise<void>;
}): Promise<void> {
  let { profile, session } = input;
  if (!input.principalVerified) {
    ({ profile, session } = await input.verify(profile, session));
  }
  try {
    await input.flush(profile, session);
  } catch (error) {
    if (error instanceof SyncHttpError && error.status === 401) {
      ({ profile, session } = await input.verify(profile, session));
      await input.flush(profile, session);
    } else {
      throw error;
    }
  }
}

export async function prepareOutboxEntries(
  workspaceKey: string,
  inputs: readonly PendingCommand[],
  storage: WorkspaceStorage,
  now: string,
): Promise<OutboxEntry[]> {
  const prepared: OutboxEntry[] = [];
  for (const input of inputs) {
    const stripped = stripEntryAttachment(newEntry(input, now));
    if (stripped.attachment !== undefined) {
      await storage.writeAttachment(
        workspaceKey,
        stripped.attachment.commentId,
        stripped.attachment.base64,
      );
    }
    prepared.push(stripped.entry);
  }
  return prepared;
}

export async function readWorkspaceDraft(
  storage: WorkspaceStorage,
  workspaceKey: string,
  key: string,
  resolvedKey: string,
): Promise<unknown> {
  const stored = await storage.readDraft(workspaceKey, resolvedKey);
  if (stored !== undefined) return stored;
  if (resolvedKey !== key) {
    const unmapped = await storage.readDraft(workspaceKey, key);
    if (unmapped !== undefined) return unmapped;
  }
  const record = await storage.read(workspaceKey);
  return record !== undefined && Object.hasOwn(record.drafts, resolvedKey)
    ? record.drafts[resolvedKey]
    : undefined;
}

export async function deleteWorkspaceDraft(
  storage: WorkspaceStorage,
  workspaceKey: string,
  key: string,
  resolvedKey: string,
): Promise<void> {
  await storage.deleteDraft(workspaceKey, resolvedKey);
  if (resolvedKey !== key) await storage.deleteDraft(workspaceKey, key);
}

export async function purgeWorkspaceStorage(
  storage: WorkspaceStorage,
  workspaceKey: string,
): Promise<void> {
  await storage.update([workspaceKey], (records) => {
    records.delete(workspaceKey);
  });
  await storage.clearWorkspaceDrafts(workspaceKey);
  await storage.clearWorkspaceAttachments(workspaceKey);
}

export async function verifyWorkspacePrincipal<
  TProfile extends { key: string; principal: { user_id: string } },
>(input: {
  profile: TProfile;
  session: SavedSession;
  stores: BrowserSessionStores;
  readRecord: (key: string) => Promise<WorkspaceRecord>;
  transport: { fetchImpl?: SyncFetch | undefined; signal: AbortSignal };
}): Promise<{
  profile: TProfile;
  session: VerifiedSession;
  record: WorkspaceRecord;
}> {
  const principal = await verifyPrincipal({
    origin: input.session.origin,
    token: input.session.token,
    ...input.transport,
  });
  if (principal.user_id !== input.profile.principal.user_id) {
    throw new SyncHttpError(401);
  }
  const record = await input.readRecord(input.profile.key);
  input.transport.signal.throwIfAborted();
  const verifiedProfile = { ...input.profile, principal };
  const verifiedSession: VerifiedSession = { ...input.session, principal };
  saveSession(input.stores, verifiedSession);
  return { profile: verifiedProfile, session: verifiedSession, record };
}

export function createSyncWorkspaceAdapter(input: {
  storage: WorkspaceStorage;
  workspaceKey: string;
  read: () => Promise<WorkspaceRecord>;
  update: (
    reconcile: (current: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
  canWrite: boolean;
}): SyncWorkspace {
  const { storage, workspaceKey, read, update, canWrite } = input;
  return {
    read,
    update,
    readAttachment: (commentId) =>
      storage.readAttachment(workspaceKey, commentId),
    deleteAttachments: (commentIds) =>
      storage.deleteAttachments(workspaceKey, commentIds),
    remapDrafts: (mapping) => storage.remapDrafts(workspaceKey, mapping),
    canWrite,
  };
}

export async function runLockedSync<
  TProfile extends { key: string; principal: { user_id: string } },
>(input: {
  lock: WorkspaceLock;
  storage: WorkspaceStorage;
  stores: BrowserSessionStores;
  profile: TProfile;
  session: VerifiedSession;
  principalVerified: boolean;
  canWrite: boolean;
  signal: AbortSignal;
  fetchImpl?: SyncFetch | undefined;
  readRecord: (key: string) => Promise<WorkspaceRecord>;
  updateRecord: (
    profile: TProfile,
    reconcile: (current: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
  onVerified: (
    profile: TProfile,
    session: VerifiedSession,
    record: WorkspaceRecord,
  ) => void;
}): Promise<void> {
  await input.lock(input.profile.key, async () => {
    input.signal.throwIfAborted();
    const transport = { fetchImpl: input.fetchImpl, signal: input.signal };
    await syncWithPrincipalFallback({
      principalVerified: input.principalVerified,
      profile: input.profile,
      session: input.session,
      verify: async (activeProfile, activeSession) => {
        const verified = await verifyWorkspacePrincipal({
          profile: activeProfile,
          session: activeSession,
          stores: input.stores,
          readRecord: input.readRecord,
          transport,
        });
        input.onVerified(verified.profile, verified.session, verified.record);
        return verified;
      },
      flush: (activeProfile, activeSession) =>
        flushWorkspace(
          activeSession,
          createSyncWorkspaceAdapter({
            storage: input.storage,
            workspaceKey: activeProfile.key,
            read: () => input.readRecord(activeProfile.key),
            update: (reconcile) => input.updateRecord(activeProfile, reconcile),
            canWrite: input.canWrite,
          }),
          transport,
        ),
    });
  });
}
