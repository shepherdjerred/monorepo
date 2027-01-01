import { Database } from "bun:sqlite";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import {
  SessionMetaSchema,
  type SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { ApnsClient } from "#src/node/apns.ts";
import {
  extractLastAssistantText,
  maybeDispatchPushForEvent,
} from "#src/node/web-push.ts";
import { ApprovalLog } from "#src/store/approval-log.ts";
import {
  publishMobileActivities,
  publishMobileRunEvent,
} from "#src/store/ios-run-state.ts";
import { IosSqliteStore } from "#src/store/ios-store.ts";
import { LibrarySqliteIndex } from "#src/store/library-index.ts";
import { PhotonSqliteStore } from "#src/store/photon-store.ts";
import { PushSqliteStore } from "#src/store/push-store.ts";
import { SearchSqliteIndex } from "#src/store/search-index.ts";
import {
  SessionStateCache,
  type SessionStreamState,
} from "#src/store/session-state-cache.ts";
import { FileTagStore } from "#src/store/tag-store.ts";
import {
  assertSafeTopicDir,
  createHomeSessionMeta,
  createTopicSessionMeta,
  discoverSessionDirs,
  ensureDefaultPromptDocs,
  ensureSessionSubdirs,
  isHighFrequencyDeltaEvent,
  isTransientStoreEvent,
  maybeAppendSessionTranscript,
  parseJsonlTolerant,
  readIrisPromptDoc,
  readSessionOutputBlob,
  recoverSessionEventsFile,
  resolveSessionAttachmentPath,
  sortSessions,
  writeSessionAttachment,
  writeSessionOutputBlob,
} from "#src/store/store-files.ts";

const META_DELTA_FLUSH_INTERVAL_MS = 2000;
const parseMeta = (raw: string) => SessionMetaSchema.parse(JSON.parse(raw));

export type StreamListener = (event: StreamEvent) => void;

export class FileSqliteSessionStore {
  private readonly db: Database;
  private readonly config: IrisDaemonConfig;
  private readonly listeners = new Map<string, Set<StreamListener>>();
  private readonly seqCounters = new Map<string, number>();
  private readonly appendQueues = new Map<string, Promise<void>>();
  private readonly stateCache = new SessionStateCache();
  private readonly ensuredDirs = new Set<string>();
  private readonly lastMetaFlushAt = new Map<string, number>();
  readonly approvals: ApprovalLog;
  readonly ios: IosSqliteStore;
  readonly apns: ApnsClient;
  readonly library: LibrarySqliteIndex;
  readonly photon: PhotonSqliteStore;
  readonly push: PushSqliteStore;
  readonly search: SearchSqliteIndex;
  readonly tags: FileTagStore;

  constructor(config: IrisDaemonConfig) {
    this.config = config;
    this.db = new Database(config.indexDbPath);
    this.approvals = new ApprovalLog(config.approvalsDir);
    this.ios = new IosSqliteStore(this.db, config.secretsDir);
    this.apns = new ApnsClient(this.ios, config.secretsDir);
    this.library = new LibrarySqliteIndex(this.db);
    this.photon = new PhotonSqliteStore(this.db);
    this.push = new PushSqliteStore(this.db);
    this.search = new SearchSqliteIndex(this.db);
    this.tags = new FileTagStore(config.irisHome);
    this.db.run(
      "PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, slug TEXT NOT NULL, meta_json TEXT NOT NULL, updated_at TEXT NOT NULL);",
    );
    this.library.initTables();
    this.photon.initTables();
    this.push.initTables();
    this.search.initTables();
  }

  async initialize(): Promise<void> {
    await this.ios.loadRegistrations();
    await ensureDefaultPromptDocs(this.config.irisHome);
    await this.tags.initialize();
    await this.ensureHomeSession();
    await this.rebuildIndex();
    if (!this.config.fixtureMode) {
      publishMobileActivities(
        this,
        this.ios.activities(),
        new Date().toISOString(),
        true,
      );
    }
  }

  async removeTagFromAllSessions(tagId: string): Promise<void> {
    for (const session of this.listSessions()) {
      if (!session.tagIds.includes(tagId)) continue;
      const tagIds = session.tagIds.filter((id) => id !== tagId);
      await this.saveSessionMeta({ ...session, tagIds });
    }
  }

  sessionDir(kind: "home" | "topic", slug: string): string {
    return kind === "home"
      ? path.join(this.config.chatsDir, "home")
      : path.join(this.config.chatsDir, "topics", slug);
  }

  getSessionDir(sessionId: string): string {
    const meta = this.getSession(sessionId);
    if (meta === null) throw new Error(`Unknown session: ${sessionId}`);
    return this.sessionDir(meta.kind, meta.slug);
  }

  getSessionScratchDir(sessionId: string): string {
    return path.join(this.getSessionDir(sessionId), "scratch");
  }

  private async ensureHomeSession(): Promise<SessionMeta> {
    const dir = this.sessionDir("home", "home");
    const metaPath = path.join(dir, "meta.json");
    if (await Bun.file(metaPath).exists()) {
      return parseMeta(await readFile(metaPath, "utf8"));
    }
    const meta = createHomeSessionMeta(this.config.defaultDeepModel);
    await this.saveSessionMeta(meta);
    return meta;
  }

  async rebuildIndex(): Promise<void> {
    this.db.run("DELETE FROM sessions;");
    this.search.clear();
    this.library.clear();
    this.stateCache.clear();
    this.ensuredDirs.clear();
    this.lastMetaFlushAt.clear();
    const dirs = await discoverSessionDirs(this.config.chatsDir);

    for (const item of dirs) {
      const metaPath = path.join(item.dir, "meta.json");
      if (!(await Bun.file(metaPath).exists())) continue;
      const meta = parseMeta(await readFile(metaPath, "utf8"));
      const lastSeq = await recoverSessionEventsFile(
        path.join(item.dir, "events.jsonl"),
        meta.id,
        meta.lastSeq,
      );
      const synced: SessionMeta = {
        ...meta,
        activeStreamId: null,
        lastSeq,
        tagIds:
          meta.tagIds.length > 0
            ? meta.tagIds
            : [...this.tags.getSessionTagIds(meta.id)],
      };
      this.seqCounters.set(synced.id, lastSeq);
      await this.saveSessionMeta(synced);
      const events = await this.readEventsAfter(synced.id, 0);
      this.search.indexSessionEvents(events);
      this.library.indexSessionEvents(events);
    }
  }

  listSessions(): readonly SessionMeta[] {
    const rows = this.db
      .query<{ meta_json: string }, []>("SELECT meta_json FROM sessions")
      .all();
    return sortSessions(rows.map((row) => parseMeta(row.meta_json)));
  }

  async deleteTopic(sessionId: string): Promise<boolean> {
    const meta = this.getSession(sessionId);
    if (meta === null) return false;
    if (meta.kind !== "topic") {
      throw new Error("Cannot delete the persistent Home session");
    }
    const targetDir = path.resolve(this.sessionDir("topic", meta.slug));
    assertSafeTopicDir(this.config.chatsDir, targetDir);
    this.db.query("DELETE FROM sessions WHERE id = ?").run(sessionId);
    this.search.deleteSession(sessionId);
    this.library.deleteSession(sessionId);
    this.seqCounters.delete(sessionId);
    this.appendQueues.delete(sessionId);
    this.stateCache.delete(sessionId);
    this.lastMetaFlushAt.delete(sessionId);
    this.ensuredDirs.delete(targetDir);
    this.listeners.delete(sessionId);
    await this.tags.setSessionTagIds(sessionId, []);
    await rm(targetDir, { recursive: true, force: true });
    return true;
  }

  getSession(sessionId: string): SessionMeta | null {
    const row = this.db
      .query<{ meta_json: string }, [string]>(
        "SELECT meta_json FROM sessions WHERE id = ?",
      )
      .get(sessionId);
    if (row === null) return null;
    const parsed = parseMeta(row.meta_json);
    const liveSeq = this.seqCounters.get(sessionId);
    return liveSeq !== undefined && liveSeq > parsed.lastSeq
      ? { ...parsed, lastSeq: liveSeq }
      : parsed;
  }

  async saveSessionMeta(meta: SessionMeta): Promise<void> {
    const dir = this.sessionDir(meta.kind, meta.slug);
    if (!this.ensuredDirs.has(dir)) {
      await ensureSessionSubdirs(dir);
      this.ensuredDirs.add(dir);
    }
    await writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify(meta, null, 2),
      "utf8",
    );
    this.db
      .query(
        "INSERT OR REPLACE INTO sessions (id, kind, slug, meta_json, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(meta.id, meta.kind, meta.slug, JSON.stringify(meta), meta.updatedAt);
    await this.tags.setSessionTagIds(meta.id, meta.tagIds);
    this.lastMetaFlushAt.set(meta.id, Date.now());
  }

  async createTopic(
    input: Parameters<typeof createTopicSessionMeta>[0],
  ): Promise<SessionMeta> {
    const meta = createTopicSessionMeta(input);
    this.seqCounters.set(meta.id, 0);
    await this.saveSessionMeta(meta);
    return meta;
  }

  nextSeq(sessionId: string): number {
    const current =
      this.seqCounters.get(sessionId) ??
      this.getSession(sessionId)?.lastSeq ??
      0;
    const next = current + 1;
    this.seqCounters.set(sessionId, next);
    return next;
  }

  private emitToListeners(event: StreamEvent): void {
    for (const listener of this.listeners.get(event.sessionId) ?? []) {
      listener(event);
    }
  }

  private async persistAndEmitDurableEvent(event: StreamEvent): Promise<void> {
    const meta = this.getSession(event.sessionId);
    if (meta === null) throw new Error(`Unknown session: ${event.sessionId}`);
    const dir = this.sessionDir(meta.kind, meta.slug);
    await appendFile(
      path.join(dir, "events.jsonl"),
      `${JSON.stringify(event)}\n`,
      "utf8",
    );
    this.stateCache.apply(event);
    const loadMessages = async () => {
      const state = await this.loadSessionState(event.sessionId);
      return state.messages;
    };
    await maybeAppendSessionTranscript(dir, event, loadMessages);
    await this.search.indexStreamEvent(event, loadMessages);
    await this.library.indexStreamEvent(event, loadMessages);
    const nowMs = Date.now();
    const lastFlush = this.lastMetaFlushAt.get(event.sessionId) ?? 0;
    const shouldFlushMeta =
      !isHighFrequencyDeltaEvent(event) ||
      nowMs - lastFlush >= META_DELTA_FLUSH_INTERVAL_MS;
    if (shouldFlushMeta) {
      await this.saveSessionMeta({
        ...meta,
        lastSeq: Math.max(meta.lastSeq, event.seq),
        updatedAt: event.timestamp,
      });
    }
    this.emitToListeners(event);
  }

  private async runQueuedAppend(
    previous: Promise<void>,
    event: StreamEvent,
  ): Promise<void> {
    try {
      await previous;
    } catch {
      // Previous error was already reported to its caller; keep queue alive.
    }
    await this.persistAndEmitDurableEvent(event);
  }

  async appendEvent(event: StreamEvent): Promise<void> {
    if (isTransientStoreEvent(event)) {
      this.getSessionDir(event.sessionId);
      this.emitToListeners(event);
      return;
    }
    const prev = this.appendQueues.get(event.sessionId) ?? Promise.resolve();
    const current = this.runQueuedAppend(prev, event);
    this.appendQueues.set(event.sessionId, current);
    await current;
    if (!this.config.fixtureMode) publishMobileRunEvent(this, event);
    maybeDispatchPushForEvent({
      config: this.config,
      pushStore: this.push,
      apns: this.apns,
      getSession: (id) => this.getSession(id),
      getLastAssistantSnippet: (id) =>
        extractLastAssistantText(this.stateCache.peek(id)?.messages ?? []),
      countPendingBadge: () =>
        this.approvals.pendingCount +
        this.listSessions().reduce((acc, s) => acc + s.unreadCount, 0),
      event,
    });
  }

  async readEventsAfter(
    sessionId: string,
    afterSeq: number,
  ): Promise<readonly StreamEvent[]> {
    const meta = this.getSession(sessionId);
    if (meta === null) return [];
    const eventsPath = path.join(
      this.sessionDir(meta.kind, meta.slug),
      "events.jsonl",
    );
    if (!(await Bun.file(eventsPath).exists())) return [];
    const recovered = parseJsonlTolerant(await readFile(eventsPath, "utf8"));
    return recovered.events.filter((event) => event.seq > afterSeq);
  }

  loadSessionState(sessionId: string): Promise<SessionStreamState> {
    return this.stateCache.load(sessionId, () =>
      this.readEventsAfter(sessionId, 0),
    );
  }

  writeOutputBlob(sessionId: string, callId: string, content: string) {
    const dir = this.getSessionDir(sessionId);
    return writeSessionOutputBlob(dir, callId, content);
  }

  readOutputBlob(sessionId: string, relRef: string) {
    return readSessionOutputBlob(this.getSessionDir(sessionId), relRef);
  }

  writeAttachment(sessionId: string, originalName: string, bytes: Uint8Array) {
    const dir = this.getSessionDir(sessionId);
    return writeSessionAttachment(dir, originalName, bytes);
  }

  resolveAttachmentPath(sessionId: string, relRef: string): string {
    return resolveSessionAttachmentPath(this.getSessionDir(sessionId), relRef);
  }

  subscribe(sessionId: string, listener: StreamListener): () => void {
    const set = this.listeners.get(sessionId) ?? new Set<StreamListener>();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(sessionId);
    };
  }

  readPromptDoc(filename: Parameters<typeof readIrisPromptDoc>[1]) {
    return readIrisPromptDoc(this.config.irisHome, filename);
  }

  close(): void {
    this.apns.close();
    this.ios.close();
    this.db.close();
  }
}
