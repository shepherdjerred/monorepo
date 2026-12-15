import type {
  SyncCommand,
  Task,
  VoiceNote,
} from "@shepherdjerred/facet-protocol";
import type { VerifiedSession } from "./session.ts";
import { bindEngineBrowserEvents, SyncScheduler } from "./sync-scheduler.ts";
import type { SyncFetch } from "./sync.ts";
import {
  initializeLocalWorkspace,
  type ConnectionInput,
} from "./workspace-connect.ts";
import { IndexedWorkspaceStorage } from "./workspace-idb.ts";
import {
  clearWorkspaceSessionStores,
  connectWorkspaceSession,
  enqueueWorkspaceEntries,
  isLogoutStorageEvent,
  mappedDraftOps,
  markWorkspaceSignedOut,
  readRequiredRecord,
  readWorkspaceAttachment,
  removeRejectedEntry,
  retryRejectedEntry,
  runEngineStartup,
  runEngineSyncCycle,
  updateActiveRecord,
  type Receipt,
} from "./workspace-record-ops.ts";
import {
  EMPTY_SNAPSHOT,
  errorMessage,
  snapshotForRecord,
  workspaceLock,
  type WorkspaceProfile,
  type WorkspaceSnapshot,
} from "./workspace-state.ts";
import {
  LOCAL_WORKSPACE_KEY,
  type WorkspaceRecord,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import type { PendingCommand } from "./workspace-sync.ts";
import {
  purgeWorkspaceStorage,
  type BrowserSessionStores,
  type WorkspaceLock,
} from "./workspace-transport.ts";
import { createWorkspaceVoiceNotes } from "./workspace-voice-notes.ts";

type EngineOptions = {
  storage?: WorkspaceStorage;
  stores?: BrowserSessionStores;
  fetchImpl?: SyncFetch;
  pageOrigin?: string;
  lock?: WorkspaceLock;
  pollIntervalMs?: number;
  backoffScheduleMs?: readonly number[];
  isVisible?: () => boolean;
};

const LOCAL_MODE_KEY = "tasknotes.web.local";

export class WorkspaceEngine {
  private snapshot: WorkspaceSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly storage: WorkspaceStorage;
  private readonly lock: WorkspaceLock;
  private readonly options: EngineOptions;
  private readonly scheduler: SyncScheduler;
  private session: VerifiedSession | null = null;
  private principalVerified = false;
  private sessionAction = new AbortController();
  private channel: BroadcastChannel | undefined;
  private cleanupEvents: (() => void) | undefined;
  private initial?: Promise<void>;
  private syncing: Promise<void> | undefined;
  private syncRequests = 0;
  private destroyed = false;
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
    this.scheduler = new SyncScheduler({
      pollIntervalMs: options.pollIntervalMs,
      backoffScheduleMs: options.backoffScheduleMs,
      isVisible: options.isVisible,
      canRun: () =>
        this.session !== null && this.snapshot.profile?.kind === "connected",
      isSyncing: () => this.syncing !== undefined,
      trigger: () => {
        void this.triggerSync(false);
      },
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

  destroy(): void {
    this.destroyed = true;
    this.scheduler.destroy();
    this.sessionAction.abort();
    this.cleanupEvents?.();
    this.cleanupEvents = undefined;
    this.channel = undefined;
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
    if (this.cleanupEvents !== undefined) return;
    const attached = bindEngineBrowserEvents({
      scheduler: this.scheduler,
      isSyncing: () => this.syncing !== undefined,
      isConnected: () => this.session !== null,
      isLogoutMatch: (key, newValue) =>
        isLogoutStorageEvent(
          this.snapshot.profile,
          this.session,
          key,
          newValue,
        ),
      onWorkspaceChanged: () => {
        void this.onWorkspaceChanged();
      },
      onLockWorkspace: () => {
        this.lockWorkspace();
      },
      onSync: () => {
        void this.sync();
      },
    });
    this.channel = attached.channel;
    this.cleanupEvents = attached.cleanup;
  }

  private load(): Promise<void> {
    this.browserEvents();
    return runEngineStartup({
      stores: this.stores(),
      storage: this.storage,
      pageOrigin: this.pageOrigin,
      localModeKey: LOCAL_MODE_KEY,
      onReady: (key, session, record) => {
        this.session = session;
        this.principalVerified = false;
        this.applyRecord(
          { kind: "connected", key, principal: session.principal },
          record,
        );
        this.scheduler.updatePoll();
        void this.sync();
      },
      onConnect: (session) => this.connect(session),
      onStartLocal: () => this.startLocal(),
      onSetup: (error) => {
        this.setSnapshot(
          error === undefined ? { phase: "setup" } : { phase: "setup", error },
        );
      },
    });
  }

  private beginChange(): AbortSignal {
    this.scheduler.stopPoll();
    this.scheduler.resetBackoff();
    this.sessionAction.abort();
    this.sessionAction = new AbortController();
    return this.sessionAction.signal;
  }

  async startLocal(): Promise<void> {
    const signal = this.beginChange();
    await initializeLocalWorkspace(
      this.storage,
      this.stores(),
      LOCAL_MODE_KEY,
      signal,
    );
    this.session = null;
    this.principalVerified = false;
    this.setSnapshot({ syncStatus: "local", error: null });
    this.applyRecord(
      { kind: "local", key: LOCAL_WORKSPACE_KEY },
      await readRequiredRecord(this.storage, LOCAL_WORKSPACE_KEY),
    );
  }

  connect(
    input: ConnectionInput,
    options: { attachLocal?: boolean } = {},
  ): Promise<void> {
    const signal = this.beginChange();
    return connectWorkspaceSession({
      connection: input,
      attachLocal: options.attachLocal === true,
      stores: this.stores(),
      storage: this.storage,
      pageOrigin: this.pageOrigin,
      localModeKey: LOCAL_MODE_KEY,
      fetchImpl: this.options.fetchImpl,
      lock: this.lock,
      signal,
      onStatus: (changes) => {
        this.setSnapshot(changes);
      },
      onConnected: (key, session, record) => {
        this.session = session;
        this.principalVerified = true;
        this.setSnapshot({ syncStatus: "synced" });
        this.applyRecord(
          { kind: "connected", key, principal: session.principal },
          record,
        );
        this.scheduler.updatePoll();
        this.notifyOtherTabs();
        void this.sync();
      },
    });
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
    const receipts = await enqueueWorkspaceEntries({
      storage: this.storage,
      profile,
      inputs,
      updateRecord: (target, update) => this.updateRecord(target, update),
    });
    if (profile.kind === "connected") {
      this.scheduler.resetBackoff();
      void this.sync();
    }
    return receipts;
  }

  private updateRecord(
    profile: WorkspaceProfile,
    update: (record: WorkspaceRecord) => WorkspaceRecord,
  ): Promise<void> {
    return updateActiveRecord({
      storage: this.storage,
      profile,
      currentProfileKey: () => this.snapshot.profile?.key,
      update,
      refreshFromDisk: () => this.refreshFromDisk(),
      notifyOtherTabs: () => {
        this.notifyOtherTabs();
      },
    });
  }

  private draftContext(write = false) {
    return {
      storage: this.storage,
      profile: this.requireProfile(write),
      tempIdMapping: this.snapshot.tempIdMapping,
    };
  }

  getDraft(key: string): Promise<unknown> {
    return mappedDraftOps.read(this.draftContext(), key);
  }

  saveDraft(key: string, value: unknown): Promise<void> {
    return mappedDraftOps.write(this.draftContext(true), key, value);
  }

  clearDraft(key: string): Promise<void> {
    return mappedDraftOps.clear(this.draftContext(), key);
  }

  async retryRejected(uuid: string, replacement?: SyncCommand): Promise<void> {
    await retryRejectedEntry(
      this.requireProfile(true),
      uuid,
      replacement,
      (profile, update) => this.updateRecord(profile, update),
    );
    await this.sync();
  }

  removeRejected(uuid: string): Promise<void> {
    return removeRejectedEntry({
      storage: this.storage,
      profile: this.requireProfile(),
      uuid,
      updateRecord: (profile, update) => this.updateRecord(profile, update),
    });
  }

  attachment(taskId: string, commentId: string): Promise<Blob> {
    return readWorkspaceAttachment({
      storage: this.storage,
      profile: this.requireProfile(),
      taskId,
      commentId,
      session: this.session,
      fetchImpl: this.options.fetchImpl,
      signal: this.sessionAction.signal,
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
    return this.triggerSync(true);
  }

  private triggerSync(resetBackoff: boolean): Promise<void> {
    if (this.session === null || this.destroyed) return Promise.resolve();
    if (resetBackoff) this.scheduler.resetBackoff();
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

  private syncOnce(): Promise<void> {
    const profile = this.snapshot.profile;
    const session = this.session;
    if (session === null || profile?.kind !== "connected") {
      return Promise.resolve();
    }
    return runEngineSyncCycle({
      lock: this.lock,
      storage: this.storage,
      stores: this.stores(),
      scheduler: this.scheduler,
      profile,
      session,
      principalVerified: this.principalVerified,
      canWrite: this.snapshot.canWrite,
      signal: this.sessionAction.signal,
      fetchImpl: this.options.fetchImpl,
      getSnapshot: () => this.snapshot,
      setSnapshot: (changes) => {
        this.setSnapshot(changes);
      },
      updateRecord: (active, reconcile) => this.updateRecord(active, reconcile),
      onVerified: (verifiedProfile, verifiedSession, record) => {
        this.session = verifiedSession;
        this.principalVerified = true;
        this.applyRecord(verifiedProfile, record);
      },
      onUnauthorized: (error) => {
        this.signOut();
        this.setSnapshot({ error: errorMessage(error) });
      },
    });
  }

  private lockWorkspace(): void {
    this.beginChange();
    this.session = null;
    this.principalVerified = false;
    clearWorkspaceSessionStores(this.stores(), LOCAL_MODE_KEY);
    this.setSnapshot({ ...EMPTY_SNAPSHOT, phase: "setup" });
  }

  signOut(): void {
    markWorkspaceSignedOut(this.stores(), this.snapshot.profile);
    this.lockWorkspace();
  }

  async removeLocalData(): Promise<void> {
    const profile = this.requireProfile();
    this.signOut();
    const remove = () => purgeWorkspaceStorage(this.storage, profile.key);
    await (profile.kind === "connected"
      ? this.lock(profile.key, remove)
      : remove());
    this.notifyOtherTabs();
  }
}

export const workspaceEngine = new WorkspaceEngine();
