import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  StreamEventSchema,
  type StreamEvent,
} from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import {
  applyStreamEvent,
  createInitialSessionStreamState,
} from "@shepherdjerred/iris-protocol/reducer";
import {
  SessionMetaSchema,
  type SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";

const DEFAULT_SOUL_MD = `# SOUL.md — Iris

You are **Iris**, Jerred's personal assistant running on \`jobs\`.
Be concise, direct, proactive, and practical. Prefer concrete answers, finished drafts, and structured interactive Iris UI widgets over long prose walls.

- On the persistent **Home** thread, you can inspect individual topic chats under \`~/.iris/chats/topics/*/transcript.md\` using bash.
- Guarded actions (1Password credentials via \`iris-cred\`, sending messages via \`iris-send\`) require Jerred's approval through the Iris broker.
`;

const DEFAULT_MEMORY_MD = `# MEMORY.md

_Persistent notes shared across Iris Home sessions. Edit carefully; Iris keeps a \`.last_good\` rollback snapshot._
`;

const DEFAULT_HEARTBEAT_MD = `# HEARTBEAT.md

_On-demand and scheduled proactive check rules._
`;

export function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 48);
  return base === "" ? "chat" : base;
}

export function parseJsonlTolerant(raw: string): {
  readonly events: readonly StreamEvent[];
  readonly hadTornTail: boolean;
  readonly cleanText: string;
} {
  const lines = raw.split("\n");
  const events: StreamEvent[] = [];
  const keptLines: string[] = [];
  let hadTornTail = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]?.trim() ?? "";
    if (line === "") continue;
    try {
      const parsed = StreamEventSchema.parse(JSON.parse(line));
      events.push(parsed);
      keptLines.push(line);
    } catch {
      if (idx >= lines.length - 2) hadTornTail = true;
    }
  }

  return {
    events,
    hadTornTail,
    cleanText: keptLines.length === 0 ? "" : `${keptLines.join("\n")}\n`,
  };
}

async function ensureFileIfMissing(
  filePath: string,
  content: string,
): Promise<void> {
  if (!(await Bun.file(filePath).exists())) {
    await writeFile(filePath, content, "utf8");
  }
}

export async function ensureDefaultPromptDocs(irisHome: string): Promise<void> {
  await ensureFileIfMissing(path.join(irisHome, "SOUL.md"), DEFAULT_SOUL_MD);
  await ensureFileIfMissing(
    path.join(irisHome, "MEMORY.md"),
    DEFAULT_MEMORY_MD,
  );
  await ensureFileIfMissing(
    path.join(irisHome, "HEARTBEAT.md"),
    DEFAULT_HEARTBEAT_MD,
  );
}

export function sortSessions(
  sessions: readonly SessionMeta[],
): readonly SessionMeta[] {
  return [...sessions].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "home" ? -1 : 1;
    const aArch = a.archivedAt !== null;
    const bArch = b.archivedAt !== null;
    if (aArch !== bArch) return aArch ? 1 : -1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export async function appendTranscriptText(
  dir: string,
  role: string,
  timestamp: string,
  parts: readonly { readonly type: string; readonly text?: string }[],
): Promise<void> {
  const text = parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("\n");
  if (text === "") return;
  await appendFile(
    path.join(dir, "transcript.md"),
    `\n### ${role} (${timestamp})\n\n${text}\n`,
    "utf8",
  );
}

const RUNNING_TOOL_STATES = new Set([
  "input_streaming",
  "input_available",
  "approval_requested",
  "approval_responded",
]);

export function buildOrphanRecoveryEvents(
  sessionId: string,
  events: readonly StreamEvent[],
  startSeq: number,
): readonly StreamEvent[] {
  let state = createInitialSessionStreamState();
  for (const evt of events) {
    state = applyStreamEvent(state, evt);
  }
  const now = new Date().toISOString();
  const recovery: StreamEvent[] = [];
  let nextSeq = startSeq;

  for (const msg of state.messages) {
    if (msg.role !== "assistant") continue;
    for (const part of msg.parts) {
      if (part.type === "tool" && RUNNING_TOOL_STATES.has(part.state)) {
        nextSeq += 1;
        recovery.push({
          seq: nextSeq,
          eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
          sessionId,
          timestamp: now,
          type: "tool_result",
          messageId: msg.id,
          toolCallId: part.toolCallId,
          state: "output_error",
          truncatedBytes: 0,
          uiErrorText: "Interrupted before completion",
          preview: "Interrupted before completion",
        });
      }
    }
    if (msg.status === "streaming") {
      nextSeq += 1;
      recovery.push({
        seq: nextSeq,
        eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
        sessionId,
        timestamp: now,
        type: "run_aborted",
        messageId: msg.id,
        reason: "daemon_restarted",
      });
    }
  }
  return recovery;
}

export async function recoverSessionEventsFile(
  eventsPath: string,
  sessionId: string,
  initialSeq: number,
): Promise<number> {
  if (!(await Bun.file(eventsPath).exists())) return initialSeq;
  const recovered = parseJsonlTolerant(await readFile(eventsPath, "utf8"));
  if (recovered.hadTornTail) {
    await writeFile(eventsPath, recovered.cleanText, "utf8");
  }
  const tailEvent = recovered.events.at(-1);
  let lastSeq =
    tailEvent === undefined ? initialSeq : Math.max(initialSeq, tailEvent.seq);
  const recovery = buildOrphanRecoveryEvents(
    sessionId,
    recovered.events,
    lastSeq,
  );
  if (recovery.length > 0) {
    const lines = recovery.map((evt) => `${JSON.stringify(evt)}\n`).join("");
    await appendFile(eventsPath, lines, "utf8");
    lastSeq = recovery.at(-1)?.seq ?? lastSeq;
  }
  return lastSeq;
}

export async function writeSessionOutputBlob(
  sessionDir: string,
  callId: string,
  content: string,
): Promise<string> {
  const relRef = `outputs/${callId.replaceAll(/[^\w-]/gu, "_")}.log`;
  await writeFile(path.join(sessionDir, relRef), content, "utf8");
  return relRef;
}

export async function readSessionOutputBlob(
  sessionDir: string,
  relRef: string,
): Promise<string> {
  if (!/^outputs\/[\w.-]+\.log$/u.test(relRef)) {
    throw new Error("Invalid output blob reference");
  }
  return readFile(path.join(sessionDir, relRef), "utf8");
}

export async function writeSessionAttachment(
  sessionDir: string,
  originalName: string,
  bytes: Uint8Array,
): Promise<{ readonly blobRef: string; readonly sizeBytes: number }> {
  const ext = path
    .extname(originalName)
    .toLowerCase()
    .replaceAll(/[^.a-z0-9]/gu, "");
  const relRef = `attachments/att-${crypto.randomUUID().slice(0, 10)}${ext === "" ? ".bin" : ext.slice(0, 10)}`;
  await mkdir(path.join(sessionDir, "attachments"), { recursive: true });
  await writeFile(path.join(sessionDir, relRef), bytes);
  return { blobRef: relRef, sizeBytes: bytes.byteLength };
}

export function resolveSessionAttachmentPath(
  sessionDir: string,
  relRef: string,
): string {
  if (!/^attachments\/[\w.-]+$/u.test(relRef)) {
    throw new Error("Invalid attachment reference");
  }
  return path.join(sessionDir, relRef);
}

export async function discoverSessionDirs(
  chatsDir: string,
): Promise<readonly { kind: "home" | "topic"; slug: string; dir: string }[]> {
  const dirs: { kind: "home" | "topic"; slug: string; dir: string }[] = [
    { kind: "home", slug: "home", dir: path.join(chatsDir, "home") },
  ];
  const topicsRoot = path.join(chatsDir, "topics");
  const entries = await readdir(topicsRoot, { withFileTypes: true }).catch(
    () => [],
  );
  for (const entry of entries) {
    if (entry.isDirectory()) {
      dirs.push({
        kind: "topic",
        slug: entry.name,
        dir: path.join(topicsRoot, entry.name),
      });
    }
  }
  return dirs;
}

export async function readIrisPromptDoc(
  irisHome: string,
  filename:
    | "SOUL.md"
    | "MEMORY.md"
    | "HEARTBEAT.md"
    | "PROACTIVE_PREFERENCES.md",
): Promise<string> {
  const filePath = path.join(irisHome, filename);
  if (!(await Bun.file(filePath).exists())) return "";
  return readFile(filePath, "utf8");
}

export function isTransientStoreEvent(event: StreamEvent): boolean {
  return (
    event.type === "tool_live_chunk" ||
    event.type === "steer_queued" ||
    event.type === "steer_cancelled"
  );
}

export function isHighFrequencyDeltaEvent(event: StreamEvent): boolean {
  return (
    event.type === "text_delta" ||
    event.type === "reasoning_delta" ||
    event.type === "tool_input_delta" ||
    event.type === "ui_widget_patch"
  );
}

export async function ensureSessionSubdirs(dir: string): Promise<void> {
  await mkdir(path.join(dir, "outputs"), { recursive: true });
  await mkdir(path.join(dir, "attachments"), { recursive: true });
  await mkdir(path.join(dir, "scratch"), { recursive: true });
}

export function createHomeSessionMeta(defaultDeepModel: string): SessionMeta {
  const now = new Date().toISOString();
  return SessionMetaSchema.parse({
    id: "home",
    kind: "home",
    title: "Iris",
    slug: "home",
    modelId: defaultDeepModel,
    createdAt: now,
    updatedAt: now,
  });
}

export function createTopicSessionMeta(input: {
  readonly title: string;
  readonly modelId: string;
  readonly modelTier: "fast" | "deep";
  readonly ephemeral: boolean;
}): SessionMeta {
  const now = new Date().toISOString();
  const id = `topic-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `${now.slice(0, 10)}-${slugifyTitle(input.title)}-${id.slice(-4)}`;
  return SessionMetaSchema.parse({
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
}

export function assertSafeTopicDir(chatsDir: string, targetDir: string): void {
  const topicsRoot = path.resolve(chatsDir, "topics");
  const resolved = path.resolve(targetDir);
  if (!resolved.startsWith(`${topicsRoot}${path.sep}`)) {
    throw new Error("Refusing to delete path outside topics directory");
  }
}

export async function maybeAppendSessionTranscript(
  dir: string,
  event: StreamEvent,
  loadMessages: () => Promise<readonly IrisMessage[]>,
): Promise<void> {
  if (event.type === "message_created") {
    await appendTranscriptText(
      dir,
      event.message.role,
      event.timestamp,
      event.message.parts,
    );
    return;
  }
  if (event.type === "turn_steered") {
    await appendTranscriptText(
      dir,
      "user",
      event.timestamp,
      event.userMessage.parts,
    );
    return;
  }
  if (event.type === "run_completed") {
    const messages = await loadMessages();
    const msg = messages.find((item) => item.id === event.messageId);
    if (msg !== undefined) {
      await appendTranscriptText(dir, "assistant", event.timestamp, msg.parts);
    }
  }
}
