import type {
  SyncCommand,
  Task,
  VoiceNote,
} from "@shepherdjerred/facet-protocol";
import { clearSession, loadSession, type VerifiedSession } from "./session.ts";
import { SyncHttpError, type SyncFetch } from "./sync.ts";
import { loadAttachment } from "./workspace-attachments.ts";
import {
  establishConnection,
  inspectSavedSession,
  type ConnectionInput,
} from "./workspace-connect.ts";
import {
  createWorkspace,
  IndexedWorkspaceStorage,
  LOCAL_WORKSPACE_KEY,
  type WorkspaceRecord,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import { createWorkspaceVoiceNotes } from "./workspace-voice-notes.ts";
import {
  appendEntries,
  discardOutboxDraft,
  newEntry,
  remapQueued,
  retryOutboxDraft,
  type PendingCommand,
} from "./workspace-sync.ts";
import {
  clearRecordDraft,
  EMPTY_SNAPSHOT,
  errorMessage,
  LOGOUT_KEY,
  resolvedDraftKey,
  snapshotForRecord,
  subscribeWorkspaceBrowserEvents,
  syncCompletion,
  syncFailureSnapshot,
  workspaceLock,
  type WorkspaceProfile,
  type WorkspaceSnapshot,
} from "./workspace-state.ts";
import {
  verifyAndFlushWorkspace,
  type BrowserSessionStores,
  type WorkspaceLock,
} from "./workspace-transport.ts";

type Receipt = { uuid: string; tempId?: string };

type EngineOptions = {
  storage?: WorkspaceStorage;
  stores?: BrowserSessionStores;
  fetchImpl?: SyncFetch;
  pageOrigin?: string;
  lock?: WorkspaceLock;
};

const LOCAL_MODE_KEY = "tasknotes.web.local";

export class WorkspaceEngine {
  private snapshot: WorkspaceSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly storage: WorkspaceStorage;
  private readonly lock: WorkspaceLock;
  private readonly options: EngineOptions;
  private session: VerifiedSession | null = null;
  private sessionAction = new AbortController();
  private channel: BroadcastChannel | undefined;
  private initial?: Promise<void>;
  private syncing: Promise<void> | undefined;
  private syncRequests = 0;
  readonly voiceNotes: ReturnType<typeof createWorkspaceVoiceNotes>;

  constructor(options: EngineOptions = {}) {
    this.options = options;
    this.storage = options.storage ?? new IndexedWorkspaceStorage();
    this.lock = options.lock ?? workspaceLock;
    this.voiceNotes = createWorkspaceVoiceNotes({
      requireSession: (write) => this.requireSession(write),
      signal: () => this.sessionAction.signal,
      fetchImpl: options.fetchImpl,
      mutate: (transform) =>
        this.updateRecord(this.requireProfile(), transform),
    });
  }

  readonly getSnapshot = (): WorkspaceSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  initialize(): Promise<void> {
    this.initial ??= this.load();
    return this.initial;
  }

  private stores(): BrowserSessionStores {
    return (
      this.options.stores ?? { local: localStorage, session: sessionStorage }
    );
  }

  private get pageOrigin(): string {
    return this.options.pageOrigin ?? location.origin;
  }

  private setSnapshot(changes: Partial<WorkspaceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...changes };
    for (const listener of this.listeners) listener();
  }

  private applyRecord(
    profile: WorkspaceProfile,
    record: WorkspaceRecord,
  ): void {
    this.setSnapshot(
      snapshotForRecord(profile, record, this.session?.origin ?? ""),
    );
  }

  private async readRecord(key: string): Promise<WorkspaceRecord> {
    const record = await this.storage.read(key);
    if (record === undefined)
      throw new Error("This workspace is no longer stored on this browser.");
    return record;
  }

  private requireProfile(write = false): WorkspaceProfile {
    const profile = this.snapshot.profile;
    if (profile === null || (write && !this.snapshot.canWrite))
      throw new Error(
        write ? "This workspace is read-only." : "Open a workspace first.",
      );
    return profile;
  }

  private requireSession(write: boolean): VerifiedSession {
    this.requireProfile(write);
    if (this.session === null)
      throw new Error("Voice notes require a connected Facet server.");
    return this.session;
  }

  private async refreshFromDisk(): Promise<void> {
    const profile = this.snapshot.profile;
    if (profile === null) return;
    const record = await this.storage.read(profile.key);
    if (this.snapshot.profile?.key !== profile.key) return;
    if (record === undefined) {
      this.lockWorkspace();
      return;
    }
    this.applyRecord(this.requireProfile(), record);
  }

  private notifyOtherTabs(): void {
    this.channel?.postMessage("changed");
  }

  private async onWorkspaceChanged(): Promise<void> {
    try {
      await this.refreshFromDisk();
    } catch (error) {
      this.setSnapshot({ syncStatus: "error", error: errorMessage(error) });
    }
  }

  private browserEvents(): void {
    this.channel = subscribeWorkspaceBrowserEvents({
      onChannelChange: () => {
        void this.onWorkspaceChanged();
      },
      onStorage: (event) => {
        const profile = this.snapshot.profile;
        if (
          profile?.kind === "connected" &&
          event.key === LOGOUT_KEY + profile.key &&
          event.newValue !== this.session?.logoutEpoch
        ) {
          this.lockWorkspace();
        }
      },
      onSyncTrigger: () => {
        void this.sync();
      },
    });
  }

  private async load(): Promise<void> {
    try {
      this.browserEvents();
      const stores = this.stores();
      const saved = loadSession(stores);
      if (saved !== null) {
        const inspected = await inspectSavedSession({
          saved,
          stores,
          storage: this.storage,
          pageOrigin: this.pageOrigin,
        });
        if (inspected.kind === "logged_out") {
          this.setSnapshot({ phase: "setup" });
        } else if (inspected.kind === "cached") {
          this.session = inspected.session;
          this.applyRecord(
            {
              kind: "connected",
              key: inspected.key,
              principal: inspected.session.principal,
            },
            inspected.record,
          );
          void this.sync();
        } else {
          await this.connect({ ...saved, origin: inspected.origin });
        }
        return;
      }
      if (stores.local.getItem(LOCAL_MODE_KEY) === "1") {
        await this.startLocal();
        return;
      }
      this.setSnapshot({ phase: "setup" });
    } catch (error) {
      if (error instanceof SyncHttpError && error.status === 401)
        clearSession(this.stores());
      this.setSnapshot({ phase: "setup", error: errorMessage(error) });
    }
  }

  private beginChange(): AbortSignal {
    this.sessionAction.abort();
    this.sessionAction = new AbortController();
    return this.sessionAction.signal;
  }

  async startLocal(): Promise<void> {
    const signal = this.beginChange();
    const key = LOCAL_WORKSPACE_KEY;
    await this.storage.update([key], (records) => {
      signal.throwIfAborted();
      if (!records.has(key)) records.set(key, createWorkspace(true));
    });
    signal.throwIfAborted();
    this.session = null;
    const stores = this.stores();
    clearSession(stores);
    stores.local.setItem(LOCAL_MODE_KEY, "1");
    this.setSnapshot({ syncStatus: "local", error: null });
    this.applyRecord({ kind: "local", key }, await this.readRecord(key));
  }

  async connect(
    input: ConnectionInput,
    options: { attachLocal?: boolean } = {},
  ): Promise<void> {
    const signal = this.beginChange();
    this.setSnapshot({ syncStatus: "syncing", error: null });
    try {
      const stores = this.stores();
      const { key, session } = await establishConnection(
        input,
        options.attachLocal === true,
        {
          stores,
          storage: this.storage,
          pageOrigin: this.pageOrigin,
          fetchImpl: this.options.fetchImpl,
          lock: this.lock,
          signal,
        },
      );
      const record = await this.readRecord(key);
      signal.throwIfAborted();
      this.session = session;
      stores.local.removeItem(LOCAL_MODE_KEY);
      this.setSnapshot({ syncStatus: "synced" });
      this.applyRecord(
        { kind: "connected", key, principal: session.principal },
        record,
      );
      this.notifyOtherTabs();
      void this.sync();
    } catch (error) {
      if (!signal.aborted)
        this.setSnapshot({ syncStatus: "error", error: errorMessage(error) });
      throw error;
    }
  }

  async enqueue(
    command: SyncCommand,
    options: { tempId?: string } = {},
  ): Promise<Receipt> {
    const [receipt] = await this.enqueueBatch([{ command, ...options }]);
    if (receipt === undefined)
      throw new Error("Facet did not save this change.");
    return receipt;
  }

  async enqueueBatch(inputs: PendingCommand[]): Promise<Receipt[]> {
    const profile = this.requireProfile(true);
    const now = new Date().toISOString();
    const entries = inputs.map((input) => newEntry(input, now));
    await this.updateRecord(profile, (record) =>
      appendEntries(
        record,
        entries.map((entry) => ({
          ...entry,
          queued: remapQueued(entry.queued, record.tempIdMapping),
        })),
      ),
    );
    if (profile.kind === "connected") void this.sync();
    return entries.map(({ queued }) => ({
      uuid: queued.uuid,
      ...(queued.temp_id === undefined ? {} : { tempId: queued.temp_id }),
    }));
  }

  private async updateRecord(
    profile: WorkspaceProfile,
    update: (record: WorkspaceRecord) => WorkspaceRecord,
  ): Promise<void> {
    await this.storage.update([profile.key], (records) => {
      if (this.snapshot.profile?.key !== profile.key)
        throw new Error("The active workspace changed.");
      const record = records.get(profile.key);
      if (record === undefined)
        throw new Error("This workspace is no longer stored on this browser.");
      records.set(profile.key, update(record));
    });
    await this.refreshFromDisk();
    this.notifyOtherTabs();
  }

  async getDraft(key: string): Promise<unknown> {
    const record = await this.readRecord(this.requireProfile().key);
    const draftKey = resolvedDraftKey(record, key);
    return Object.hasOwn(record.drafts, draftKey)
      ? record.drafts[draftKey]
      : undefined;
  }

  saveDraft(key: string, value: unknown): Promise<void> {
    return this.updateRecord(this.requireProfile(true), (record) => ({
      ...record,
      drafts: { ...record.drafts, [resolvedDraftKey(record, key)]: value },
    }));
  }

  clearDraft(key: string): Promise<void> {
    return this.updateRecord(this.requireProfile(), (record) =>
      clearRecordDraft(record, key),
    );
  }

  async retryRejected(uuid: string, replacement?: SyncCommand): Promise<void> {
    await this.updateRecord(this.requireProfile(true), (record) =>
      retryOutboxDraft(record, uuid, replacement),
    );
    await this.sync();
  }

  removeRejected(uuid: string): Promise<void> {
    return this.updateRecord(this.requireProfile(), (record) =>
      discardOutboxDraft(record, uuid),
    );
  }

  async attachment(taskId: string, commentId: string): Promise<Blob> {
    const signal = this.sessionAction.signal;
    const record = await this.readRecord(this.requireProfile().key);
    signal.throwIfAborted();
    return await loadAttachment(taskId, commentId, {
      record,
      session: this.session,
      fetchImpl: this.options.fetchImpl,
      signal,
    });
  }

  upsertVoiceNote = (note: VoiceNote): Promise<void> =>
    this.voiceNotes.upsert(note);

  mergePromotedVoiceNote = (task: Task, voiceNote: VoiceNote): Promise<void> =>
    this.voiceNotes.mergePromoted(task, voiceNote);

  markVoiceNoteDeleted = (id: string): Promise<void> =>
    this.voiceNotes.markDeleted(id);

  syncNow = (): Promise<void> => this.sync();

  sync(): Promise<void> {
    if (this.session === null) return Promise.resolve();
    this.syncRequests += 1;
    this.syncing ??= this.runSync();
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    try {
      let covered: number;
      do {
        covered = this.syncRequests;
        await this.syncOnce();
      } while (covered !== this.syncRequests);
    } finally {
      this.syncing = undefined;
    }
  }

  private async syncOnce(): Promise<void> {
    const profile = this.snapshot.profile;
    const session = this.session;
    const signal = this.sessionAction.signal;
    if (session === null || profile?.kind !== "connected") return;
    this.setSnapshot({ syncStatus: "syncing", error: null });
    try {
      await this.lock(profile.key, () =>
        verifyAndFlushWorkspace(
          session,
          {
            read: () => this.readRecord(profile.key),
            onVerified: (verifiedSession, record) => {
              this.session = verifiedSession;
              this.applyRecord(
                { ...profile, principal: verifiedSession.principal },
                record,
              );
              return this.snapshot.canWrite;
            },
            update: (verifiedSession, reconcile) =>
              this.updateRecord(
                { ...profile, principal: verifiedSession.principal },
                reconcile,
              ),
          },
          { fetchImpl: this.options.fetchImpl, signal },
        ),
      );
      if (!signal.aborted) this.setSnapshot(syncCompletion(this.snapshot));
    } catch (error) {
      if (!signal.aborted) this.syncFailure(error);
    }
  }

  private syncFailure(error: unknown): void {
    if (error instanceof SyncHttpError && error.status === 401) {
      this.signOut();
      this.setSnapshot({ error: errorMessage(error) });
      return;
    }
    this.setSnapshot(syncFailureSnapshot(error));
  }

  private lockWorkspace(): void {
    this.beginChange();
    this.session = null;
    const stores = this.stores();
    clearSession(stores);
    stores.local.removeItem(LOCAL_MODE_KEY);
    this.setSnapshot({ ...EMPTY_SNAPSHOT, phase: "setup" });
  }

  signOut(): void {
    const profile = this.snapshot.profile;
    if (profile?.kind === "connected") {
      this.stores().local.setItem(
        LOGOUT_KEY + profile.key,
        crypto.randomUUID(),
      );
    }
    this.lockWorkspace();
  }

  async removeLocalData(): Promise<void> {
    const profile = this.requireProfile();
    this.signOut();
    const remove = () =>
      this.storage.update([profile.key], (records) => {
        records.delete(profile.key);
      });
    await (profile.kind === "connected"
      ? this.lock(profile.key, remove)
      : remove());
    this.notifyOtherTabs();
  }
}

export const workspaceEngine = new WorkspaceEngine();
