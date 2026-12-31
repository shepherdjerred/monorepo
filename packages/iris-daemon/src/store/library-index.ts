import type { Database } from "bun:sqlite";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type {
  FilePart,
  IrisMessage,
} from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";

export type LibraryCategory = "visualizer" | "image" | "document" | "media";

export type LibraryAttachmentItem = {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly messageId: string;
  readonly partId: string;
  readonly role: "user" | "assistant";
  readonly blobRef: string;
  readonly filename: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly caption: string | null;
  readonly category: LibraryCategory;
  readonly hasThumbnail: boolean;
  readonly createdAt: string;
};

export type ListLibraryAttachmentsOptions = {
  readonly category?: LibraryCategory | "all" | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly sessionsById: ReadonlyMap<string, SessionMeta>;
};

type AttachmentIndexRow = {
  readonly id: string;
  readonly session_id: string;
  readonly message_id: string;
  readonly part_id: string;
  readonly role: string;
  readonly blob_ref: string;
  readonly filename: string;
  readonly name: string;
  readonly media_type: string;
  readonly size_bytes: number;
  readonly caption: string | null;
  readonly category: string;
  readonly created_at: string;
};

const RASTER_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/heic",
  "image/heif",
]);

const RASTER_IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".heic",
  ".heif",
]);

const THUMBNAIL_EXTS = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
  ".avif",
  ".mp4",
  ".mov",
  ".m4v",
  ".key",
  ".pages",
  ".numbers",
  ".docx",
  ".pptx",
  ".xlsx",
]);

const SELECT_COLUMNS =
  "id, session_id, message_id, part_id, role, blob_ref, filename, name, media_type, size_bytes, caption, category, created_at";

function normalizeType(mediaType: string): string {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isHtmlAttachment(baseType: string, ext: string): boolean {
  return baseType === "text/html" || ext === ".html" || ext === ".htm";
}

function extractFilename(blobRef: string): string {
  return blobRef.startsWith("attachments/")
    ? blobRef.slice("attachments/".length)
    : path.basename(blobRef);
}

function parseCategory(raw: string): LibraryCategory {
  if (
    raw === "visualizer" ||
    raw === "image" ||
    raw === "document" ||
    raw === "media"
  ) {
    return raw;
  }
  return "document";
}

export function classifyAttachmentCategory(
  mediaType: string,
  name: string,
): LibraryCategory {
  const base = normalizeType(mediaType);
  const ext = path.extname(name).toLowerCase();
  if (isHtmlAttachment(base, ext)) return "visualizer";
  if (
    RASTER_IMAGE_TYPES.has(base) ||
    ((base === "" || base === "application/octet-stream") &&
      RASTER_IMAGE_EXTS.has(ext))
  ) {
    return "image";
  }
  if (base.startsWith("video/") || base.startsWith("audio/")) return "media";
  return "document";
}

export function supportsThumbnail(mediaType: string, name: string): boolean {
  const base = normalizeType(mediaType);
  const ext = path.extname(name).toLowerCase();
  if (isHtmlAttachment(base, ext) || base.startsWith("audio/")) return false;
  if (
    base === "application/pdf" ||
    RASTER_IMAGE_TYPES.has(base) ||
    base.startsWith("video/")
  ) {
    return true;
  }
  return THUMBNAIL_EXTS.has(ext);
}

function matchesFilterQuery(
  needle: string,
  row: AttachmentIndexRow,
  sessionTitle: string,
): boolean {
  if (needle === "") return true;
  if (row.name.toLowerCase().includes(needle)) return true;
  if (sessionTitle.toLowerCase().includes(needle)) return true;
  return (row.caption ?? "").toLowerCase().includes(needle);
}

function mapRowToItem(
  row: AttachmentIndexRow,
  session: SessionMeta,
  role: "user" | "assistant",
): LibraryAttachmentItem {
  return {
    id: row.id,
    sessionId: session.id,
    sessionTitle: session.title,
    sessionKind: session.kind,
    messageId: row.message_id,
    partId: row.part_id,
    role,
    blobRef: row.blob_ref,
    filename: row.filename,
    name: row.name,
    mediaType: row.media_type,
    sizeBytes: row.size_bytes,
    caption: row.caption,
    category: parseCategory(row.category),
    hasThumbnail: supportsThumbnail(row.media_type, row.name),
    createdAt: row.created_at,
  };
}

export class LibrarySqliteIndex {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  initTables(): void {
    this.db.run(
      `CREATE TABLE IF NOT EXISTS attachments_index (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL,
        part_id TEXT NOT NULL, role TEXT NOT NULL, blob_ref TEXT NOT NULL,
        filename TEXT NOT NULL, name TEXT NOT NULL, media_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL, caption TEXT, category TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`,
    );
    this.db.run(
      "CREATE INDEX IF NOT EXISTS idx_attachments_index_session ON attachments_index (session_id);",
    );
    this.db.run(
      "CREATE INDEX IF NOT EXISTS idx_attachments_index_category ON attachments_index (category);",
    );
    this.db.run(
      "CREATE INDEX IF NOT EXISTS idx_attachments_index_created_at ON attachments_index (created_at DESC);",
    );
  }

  clear(): void {
    this.db.run("DELETE FROM attachments_index;");
  }

  private insertFileRow(row: {
    readonly sessionId: string;
    readonly messageId: string;
    readonly role: "user" | "assistant";
    readonly createdAt: string;
    readonly part: FilePart;
  }): void {
    const { part } = row;
    this.db
      .query(
        `INSERT OR REPLACE INTO attachments_index (${SELECT_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `${row.messageId}:${part.partId}`,
        row.sessionId,
        row.messageId,
        part.partId,
        row.role,
        part.blobRef,
        extractFilename(part.blobRef),
        part.name,
        part.mediaType,
        part.sizeBytes,
        part.caption ?? null,
        classifyAttachmentCategory(part.mediaType, part.name),
        row.createdAt,
      );
  }

  private replaceMessageRows(msg: IrisMessage): void {
    if (msg.role === "system") return;
    this.db
      .query("DELETE FROM attachments_index WHERE message_id = ?")
      .run(msg.id);
    for (const part of msg.parts) {
      if (part.type !== "file") continue;
      this.insertFileRow({
        sessionId: msg.sessionId,
        messageId: msg.id,
        role: msg.role,
        createdAt: msg.createdAt,
        part,
      });
    }
  }

  upsertMessage(msg: IrisMessage): void {
    if (msg.role === "system") return;
    this.db.transaction(() => {
      this.replaceMessageRows(msg);
    })();
  }

  indexSessionEvents(events: readonly StreamEvent[]): void {
    if (events.length === 0) return;
    const reduced = events.reduce(
      (state, evt) => applyStreamEvent(state, evt),
      createInitialSessionStreamState(),
    );
    this.db.transaction(() => {
      for (const message of reduced.messages) {
        this.replaceMessageRows(message);
      }
    })();
  }

  private async upsertByMessageId(
    messageId: string,
    loadMessages: () => Promise<readonly IrisMessage[]>,
  ): Promise<boolean> {
    const messages = await loadMessages();
    const match = messages.find((entry) => entry.id === messageId);
    if (match === undefined) return false;
    this.upsertMessage(match);
    return true;
  }

  async indexStreamEvent(
    event: StreamEvent,
    loadMessages: () => Promise<readonly IrisMessage[]>,
  ): Promise<void> {
    if (event.type === "message_created") {
      this.upsertMessage(event.message);
      return;
    }
    if (event.type === "file_attached") {
      const synced = await this.upsertByMessageId(
        event.messageId,
        loadMessages,
      );
      if (!synced) {
        this.insertFileRow({
          sessionId: event.sessionId,
          messageId: event.messageId,
          role: "assistant",
          createdAt: event.timestamp,
          part: {
            type: "file",
            partId: event.partId,
            blobRef: event.blobRef,
            name: event.name,
            mediaType: event.mediaType,
            sizeBytes: event.sizeBytes,
            ...(event.caption === undefined ? {} : { caption: event.caption }),
          },
        });
      }
      return;
    }
    if (event.type === "turn_steered") {
      this.upsertMessage(event.userMessage);
      await this.upsertByMessageId(
        event.previousAssistantMessageId,
        loadMessages,
      );
      return;
    }
    if (event.type === "run_completed") {
      await this.upsertByMessageId(event.messageId, loadMessages);
    }
  }

  deleteSession(sessionId: string): void {
    this.db
      .query("DELETE FROM attachments_index WHERE session_id = ?")
      .run(sessionId);
  }

  private iterateCategoryRows(
    category: LibraryCategory | "all",
  ): IterableIterator<AttachmentIndexRow> {
    if (category === "all") {
      return this.db
        .query<AttachmentIndexRow, []>(
          `SELECT ${SELECT_COLUMNS} FROM attachments_index ORDER BY created_at DESC, id DESC`,
        )
        .iterate();
    }
    return this.db
      .query<AttachmentIndexRow, [LibraryCategory]>(
        `SELECT ${SELECT_COLUMNS} FROM attachments_index WHERE category = ? ORDER BY created_at DESC, id DESC`,
      )
      .iterate(category);
  }

  list(
    options: ListLibraryAttachmentsOptions,
  ): readonly LibraryAttachmentItem[] {
    const limit = options.limit ?? 80;
    if (limit <= 0) return [];
    const needle = (options.query ?? "").trim().toLowerCase();
    const items: LibraryAttachmentItem[] = [];

    for (const row of this.iterateCategoryRows(options.category ?? "all")) {
      const session = options.sessionsById.get(row.session_id);
      if (session === undefined) continue;
      if (row.role !== "user" && row.role !== "assistant") continue;
      if (!matchesFilterQuery(needle, row, session.title)) continue;
      items.push(mapRowToItem(row, session, row.role));
      if (items.length >= limit) break;
    }
    return items;
  }
}
