import { Database } from "bun:sqlite";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { ResearchWorkerState } from "@shepherdjerred/iris-protocol/interactive";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import {
  SessionMetaSchema,
  type SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import {
  extractLastAssistantText,
  maybeDispatchPushForEvent,
} from "#src/node/web-push.ts";
import { ApprovalSqliteStore } from "#src/store/approval-store.ts";
import { LibrarySqliteIndex } from "#src/store/library-index.ts";
import { PhotonSqliteStore } from "#src/store/photon-store.ts";
import { PushSqliteStore } from "#src/store/push-store.ts";
import { SearchSqliteIndex } from "#src/store/search-index.ts";
import {
  discoverSessionDirs,
  ensureDefaultPromptDocs,
  isHighFrequencyDeltaEvent,
  isTransientStoreEvent,
  maybeAppendSessionTranscript,
  parseJsonlTolerant,
  readIrisPromptDoc,
  readSessionOutputBlob,
  recoverSessionEventsFile,
  resolveSessionAttachmentPath,
  slugifyTitle,
  sortSessions,
  writeSessionAttachment,
  writeSessionOutputBlob,
} from "#src/store/store-files.ts";

type SessionStreamState = ReturnType<typeof createInitialSessionStreamState>;
const META_DELTA_FLUSH_INTERVAL_MS = 2000;
const parseMeta = (raw: string) => SessionMetaSchema.parse(JSON.parse(raw));

export type StreamListener = (event: StreamEvent) => void;

export class FileSqliteSessionStore {
  private readonly db: Database;
  private readonly config: IrisDaemonConfig;
  private readonly listeners = new Map<string, Set<StreamListener>>();
  private readonly seqCounters = new Map<string, number>();
  private readonly appendQueues = new Map<string, Promise<void>>();
  private readonly stateCache = new Map<string, SessionStreamState>();
  private readonly ensuredDirs = new Set<string>();
  private readonly lastMetaFlushAt = new Map<string, number>();
  readonly approvals: ApprovalSqliteStore;
  readonly library: LibrarySqliteIndex;
  readonly photon: PhotonSqliteStore;
  readonly push: PushSqliteStore;
  readonly search: SearchSqliteIndex;

  constructor(config: IrisDaemonConfig) {
    this.config = config;
    this.db = new Database(config.indexDbPath);
    this.approvals = new ApprovalSqliteStore(this.db, config.approvalsDir);
    this.library = new LibrarySqliteIndex(this.db);
    this.photon = new PhotonSqliteStore(this.db);
    this.push = new PushSqliteStore(this.db);
    this.search = new SearchSqliteIndex(this.db);
    this.db.run(
      "PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, slug TEXT NOT NULL, meta_json TEXT NOT NULL, updated_at TEXT NOT NULL);",
    );
    this.approvals.initTables();
    this.library.initTables();
    this.photon.initTables();
    this.push.initTables();
    this.search.initTables();
  }

  async initialize(): Promise<void> {
    await ensureDefaultPromptDocs(this.config.irisHome);
    await this.ensureHomeSession();
    await this.rebuildIndex();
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
    const now = new Date().toISOString();
    const meta = SessionMetaSchema.parse({
      id: "home",
      kind: "home",
      title: "Iris",
      slug: "home",
      modelId: this.config.defaultDeepModel,
      createdAt: now,
      updatedAt: now,
    });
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
      const synced: SessionMeta = { ...meta, activeStreamId: null, lastSeq };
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
    const topicsRoot = path.resolve(this.config.chatsDir, "topics");
    const targetDir = path.resolve(this.sessionDir("topic", meta.slug));
    if (!targetDir.startsWith(`${topicsRoot}${path.sep}`)) {
      throw new Error("Refusing to delete path outside topics directory");
    }
    this.db.query("DELETE FROM sessions WHERE id = ?").run(sessionId);
    this.approvals.deleteSessionRules(sessionId);
    this.search.deleteSession(sessionId);
    this.library.deleteSession(sessionId);
    this.seqCounters.delete(sessionId);
    this.appendQueues.delete(sessionId);
    this.stateCache.delete(sessionId);
    this.lastMetaFlushAt.delete(sessionId);
    this.ensuredDirs.delete(targetDir);
    this.listeners.delete(sessionId);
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
      await mkdir(path.join(dir, "outputs"), { recursive: true });
      await mkdir(path.join(dir, "attachments"), { recursive: true });
      await mkdir(path.join(dir, "scratch"), { recursive: true });
      this.ensuredDirs.add(dir);
    }
    const metaJson = JSON.stringify(meta, null, 2);
    await writeFile(path.join(dir, "meta.json"), metaJson, "utf8");
    this.db
      .query(
        "INSERT OR REPLACE INTO sessions (id, kind, slug, meta_json, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(meta.id, meta.kind, meta.slug, JSON.stringify(meta), meta.updatedAt);
    this.lastMetaFlushAt.set(meta.id, Date.now());
  }

  async createTopic(input: {
    readonly title: string;
    readonly modelId: string;
    readonly modelTier: "fast" | "deep";
    readonly ephemeral: boolean;
  }): Promise<SessionMeta> {
    const now = new Date().toISOString();
    const id = `topic-${crypto.randomUUID().slice(0, 8)}`;
    const slug = `${now.slice(0, 10)}-${slugifyTitle(input.title)}-${id.slice(-4)}`;
    const meta = SessionMetaSchema.parse({
      id,
      kind: "topic",
      title: input.title,
      slug,
      modelId: input.modelId,
      modelTier: input.modelTier,
      ephemeral: input.ephemeral,
      createdAt: now,
      updatedAt: now,
    });
    this.seqCounters.set(id, 0);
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
    const subscribers = this.listeners.get(event.sessionId);
    if (subscribers !== undefined) {
      for (const listener of subscribers) listener(event);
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
    const cached = this.stateCache.get(event.sessionId);
    if (cached !== undefined) {
      this.stateCache.set(event.sessionId, applyStreamEvent(cached, event));
    }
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
    maybeDispatchPushForEvent({
      config: this.config,
      pushStore: this.push,
      getSession: (id) => this.getSession(id),
      getLastAssistantSnippet: (id) =>
        extractLastAssistantText(this.stateCache.get(id)?.messages ?? []),
      countPendingBadge: () =>
        this.approvals.listPendingApprovals().length +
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

  async loadSessionState(sessionId: string): Promise<{
    readonly messages: readonly IrisMessage[];
    readonly highestSeq: number;
    readonly researchWorkers: readonly ResearchWorkerState[];
  }> {
    let state = this.stateCache.get(sessionId);
    if (state === undefined) {
      state = createInitialSessionStreamState();
      for (const event of await this.readEventsAfter(sessionId, 0)) {
        state = applyStreamEvent(state, event);
      }
      this.stateCache.set(sessionId, state);
    }
    return {
      messages: state.messages,
      highestSeq: state.highestSeq,
      researchWorkers: state.researchWorkers,
    };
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

  readPromptDoc(
    filename: Parameters<typeof readIrisPromptDoc>[1],
  ): Promise<string> {
    return readIrisPromptDoc(this.config.irisHome, filename);
  }

  close(): void {
    this.db.close();
  }
}
