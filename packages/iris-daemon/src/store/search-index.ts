import type { Database } from "bun:sqlite";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";

export const SEARCH_SNIPPET_MARK_START = "\u{E000}";
export const SEARCH_SNIPPET_MARK_END = "\u{E001}";
const SEARCH_SNIPPET_ELLIPSIS = "…";
const MAX_FTS_TOKENS = 16;

export type MessageSearchHit = {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly archived: boolean;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly createdAt: string;
  readonly snippet: string;
};

export type SearchMessagesOptions = {
  readonly query: string;
  readonly includeArchived: boolean;
  readonly limit: number;
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
};

type SearchRow = {
  readonly session_id: string;
  readonly message_id: string;
  readonly role: string;
  readonly created_at: string;
  readonly snippet: string;
};

function stripControlAndQuotes(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const isBlocked = ch === '"' || code === 0x7f || code < 0x20;
    out += isBlocked ? " " : ch;
  }
  return out;
}

export function sanitizeFts5Query(raw: string): string | null {
  const terms = stripControlAndQuotes(raw)
    .split(/\s+/u)
    .map((term) => term.trim())
    .filter((term) => term !== "" && /[\p{L}\p{N}]/u.test(term))
    .slice(0, MAX_FTS_TOKENS);
  if (terms.length === 0) return null;
  return terms.map((term) => `"${term}"*`).join(" AND ");
}

function pushTrimmed(chunks: string[], value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed !== undefined && trimmed !== "") chunks.push(trimmed);
}

function extractSearchableBody(msg: IrisMessage): string {
  const chunks: string[] = [];
  for (const part of msg.parts) {
    switch (part.type) {
      case "text":
        pushTrimmed(chunks, part.text);
        break;
      case "tool":
        pushTrimmed(chunks, part.summary);
        break;
      case "file":
        pushTrimmed(chunks, part.name);
        pushTrimmed(chunks, part.caption);
        break;
      case "reasoning":
      case "source_url":
      case "step_start":
      case "ui_widget":
        break;
    }
  }
  return chunks
    .join("\n")
    .replaceAll(/[\u{E000}\u{E001}]/gu, "")
    .trim();
}

export class SearchSqliteIndex {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  initTables(): void {
    this.db.run(`
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        session_id UNINDEXED,
        message_id UNINDEXED,
        role UNINDEXED,
        created_at UNINDEXED,
        body,
        tokenize='porter unicode61'
      );
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS messages_fts_meta (
        message_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL
      );
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_messages_fts_meta_session
      ON messages_fts_meta (session_id);
    `);
  }

  clear(): void {
    this.db.run("DELETE FROM messages_fts;");
    this.db.run("DELETE FROM messages_fts_meta;");
  }

  private writeUpsert(msg: IrisMessage): void {
    if (msg.role === "system") return;
    const body = extractSearchableBody(msg);
    const existed =
      this.db
        .query<{ message_id: string }, [string]>(
          "SELECT message_id FROM messages_fts_meta WHERE message_id = ? LIMIT 1",
        )
        .get(msg.id) !== null;
    if (existed) {
      this.db
        .query("DELETE FROM messages_fts WHERE message_id = ?")
        .run(msg.id);
      this.db
        .query("DELETE FROM messages_fts_meta WHERE message_id = ?")
        .run(msg.id);
    }
    if (body === "") return;
    this.db
      .query(
        "INSERT INTO messages_fts (session_id, message_id, role, created_at, body) VALUES (?, ?, ?, ?, ?)",
      )
      .run(msg.sessionId, msg.id, msg.role, msg.createdAt, body);
    this.db
      .query(
        "INSERT OR REPLACE INTO messages_fts_meta (message_id, session_id) VALUES (?, ?)",
      )
      .run(msg.id, msg.sessionId);
  }

  upsertMessage(msg: IrisMessage): void {
    if (msg.role === "system") return;
    this.db.transaction(() => {
      this.writeUpsert(msg);
    })();
  }

  indexSessionEvents(events: readonly StreamEvent[]): void {
    if (events.length === 0) return;
    let state = createInitialSessionStreamState();
    for (const event of events) {
      state = applyStreamEvent(state, event);
    }
    this.db.transaction(() => {
      for (const msg of state.messages) {
        this.writeUpsert(msg);
      }
    })();
  }

  async indexStreamEvent(
    event: StreamEvent,
    loadMessages: () => Promise<readonly IrisMessage[]>,
  ): Promise<void> {
    if (event.type === "message_created") {
      this.upsertMessage(event.message);
      return;
    }
    if (event.type === "turn_steered") {
      this.upsertMessage(event.userMessage);
      const messages = await loadMessages();
      const previous = messages.find(
        (item) => item.id === event.previousAssistantMessageId,
      );
      if (previous !== undefined) this.upsertMessage(previous);
      return;
    }
    if (event.type === "run_completed") {
      const messages = await loadMessages();
      const msg = messages.find((item) => item.id === event.messageId);
      if (msg !== undefined) this.upsertMessage(msg);
    }
  }

  deleteSession(sessionId: string): void {
    this.db.transaction(() => {
      this.db
        .query("DELETE FROM messages_fts WHERE session_id = ?")
        .run(sessionId);
      this.db
        .query("DELETE FROM messages_fts_meta WHERE session_id = ?")
        .run(sessionId);
    })();
  }

  search(options: SearchMessagesOptions): readonly MessageSearchHit[] {
    if (options.limit <= 0) return [];
    const ftsQuery = sanitizeFts5Query(options.query);
    if (ftsQuery === null) return [];

    const stmt = this.db.query<SearchRow, [string, string, string, string]>(`
      SELECT
        session_id,
        message_id,
        role,
        created_at,
        snippet(messages_fts, 4, ?, ?, ?, 20) AS snippet
      FROM messages_fts
      WHERE messages_fts MATCH ?
      ORDER BY bm25(messages_fts), created_at DESC
    `);

    const hits: MessageSearchHit[] = [];
    for (const row of stmt.iterate(
      SEARCH_SNIPPET_MARK_START,
      SEARCH_SNIPPET_MARK_END,
      SEARCH_SNIPPET_ELLIPSIS,
      ftsQuery,
    )) {
      const session = options.sessionsById.get(row.session_id);
      if (session === undefined) continue;
      const archived = session.archivedAt !== null;
      if (archived && !options.includeArchived) continue;
      if (row.role !== "user" && row.role !== "assistant") continue;
      hits.push({
        sessionId: session.id,
        sessionTitle: session.title,
        sessionKind: session.kind,
        archived,
        messageId: row.message_id,
        role: row.role,
        createdAt: row.created_at,
        snippet: row.snippet,
      });
      if (hits.length >= options.limit) break;
    }
    return hits;
  }
}
