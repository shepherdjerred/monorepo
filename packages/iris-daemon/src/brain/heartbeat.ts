import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { z } from "zod";
import type { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import type { DelegateAskResult } from "#src/brain/delegate-runner.ts";
import {
  computeHeartbeatDigestHash,
  isWithinHeartbeatHours,
} from "#src/brain/heartbeat-digest.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const HeartbeatOutcomeSchema = z.enum([
  "never",
  "quiet_hours",
  "unchanged",
  "silent",
  "notified",
  "error",
]);
export type HeartbeatOutcome = z.infer<typeof HeartbeatOutcomeSchema>;

export type HeartbeatStatus = {
  readonly enabled: boolean;
  readonly schedule: string;
  readonly quietHours: string;
  readonly lastTickAt: string | null;
  readonly lastChangedAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastOutcome: HeartbeatOutcome;
  readonly lastSummary: string | null;
};

export type HeartbeatTickResult = {
  readonly ran: boolean;
  readonly outcome: HeartbeatOutcome;
  readonly summary: string;
  readonly messageId?: string;
};

export type HeartbeatHistoryEntry = {
  readonly timestamp: string;
  readonly trigger: "scheduled" | "manual";
  readonly outcome: HeartbeatOutcome;
  readonly summary: string;
  readonly messageId?: string;
};

type TickContext = {
  readonly config: IrisDaemonConfig;
  readonly prev: HeartbeatStatus;
  readonly nowIso: string;
  readonly trigger: "scheduled" | "manual";
};

const HeartbeatHistoryEntrySchema = z.object({
  timestamp: z.string(),
  trigger: z.enum(["scheduled", "manual"]),
  outcome: HeartbeatOutcomeSchema,
  summary: z.string(),
  messageId: z.string().optional(),
});

const PersistedHeartbeatStatusSchema = z.object({
  lastTickAt: z.string().nullable().default(null),
  lastChangedAt: z.string().nullable().default(null),
  lastRunAt: z.string().nullable().default(null),
  lastOutcome: HeartbeatOutcomeSchema.default("never"),
  lastSummary: z.string().nullable().default(null),
});

const MAX_HEARTBEAT_HISTORY = 100;
const HISTORY_FILE = "heartbeat-history.jsonl";
const HEARTBEAT_SYSTEM_INSTRUCTIONS =
  "You are Iris's proactive read-only heartbeat on jobs. Run quick bare brokered CLI checks (`msgs`, `mail`, `cal`, `facet`, `contacts`) as needed, update `~/.iris/workspace/heartbeat-notified.json` for newly surfaced items, and reply with literally `[SILENT]` if nothing needs Jerred's attention.";

const DEFAULT_HEARTBEAT_STATUS: HeartbeatStatus = {
  enabled: true,
  schedule: "Every 30 min · 08:30–22:00 PT",
  quietHours: "22:00–08:30 PT",
  lastTickAt: null,
  lastChangedAt: null,
  lastRunAt: null,
  lastOutcome: "never",
  lastSummary: null,
};

function runFile(config: IrisDaemonConfig, name: string): string {
  return path.join(config.runDir, name);
}

export async function readHeartbeatStatus(
  config: IrisDaemonConfig,
): Promise<HeartbeatStatus> {
  try {
    const raw = await readFile(
      runFile(config, "heartbeat-status.json"),
      "utf8",
    );
    const parsed = PersistedHeartbeatStatusSchema.safeParse(JSON.parse(raw));
    return parsed.success
      ? { ...DEFAULT_HEARTBEAT_STATUS, ...parsed.data }
      : { ...DEFAULT_HEARTBEAT_STATUS };
  } catch {
    return { ...DEFAULT_HEARTBEAT_STATUS };
  }
}

function parseHistoryLine(rawLine: string): HeartbeatHistoryEntry | null {
  const line = rawLine.trim();
  if (line === "") return null;
  try {
    const parsed = HeartbeatHistoryEntrySchema.safeParse(JSON.parse(line));
    if (!parsed.success) return null;
    const { messageId, ...rest } = parsed.data;
    return messageId === undefined ? rest : { ...rest, messageId };
  } catch {
    return null;
  }
}

function parseHistoryLines(raw: string): HeartbeatHistoryEntry[] {
  const entries: HeartbeatHistoryEntry[] = [];
  for (const rawLine of raw.split("\n")) {
    const entry = parseHistoryLine(rawLine);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

export async function readHeartbeatHistory(
  config: IrisDaemonConfig,
  limit = 50,
): Promise<readonly HeartbeatHistoryEntry[]> {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 50;
  if (cap === 0) return [];
  const raw = await readFile(runFile(config, HISTORY_FILE), "utf8").catch(
    () => "",
  );
  return raw === "" ? [] : parseHistoryLines(raw).reverse().slice(0, cap);
}

async function appendHeartbeatHistory(
  config: IrisDaemonConfig,
  entry: HeartbeatHistoryEntry,
): Promise<void> {
  const filePath = runFile(config, HISTORY_FILE);
  const raw = await readFile(filePath, "utf8").catch(() => "");
  const kept = parseHistoryLines(raw).slice(-(MAX_HEARTBEAT_HISTORY - 1));
  kept.push(entry);
  const payload = `${kept.map((item) => JSON.stringify(item)).join("\n")}\n`;
  const tmpPath = `${filePath}.tmp.${crypto.randomUUID()}`;
  try {
    await writeFile(tmpPath, payload, "utf8");
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => null);
    throw error;
  }
}

async function persistTickOutcome(
  ctx: TickContext,
  result: HeartbeatTickResult,
  statusSummary?: string,
): Promise<HeartbeatTickResult> {
  const status: HeartbeatStatus = {
    ...ctx.prev,
    lastTickAt: ctx.nowIso,
    ...(result.ran ? { lastChangedAt: ctx.nowIso, lastRunAt: ctx.nowIso } : {}),
    lastOutcome: result.outcome,
    lastSummary: statusSummary ?? result.summary,
  };
  await mkdir(ctx.config.runDir, { recursive: true });
  await writeFile(
    runFile(ctx.config, "heartbeat-status.json"),
    `${JSON.stringify(status, null, 2)}\n`,
    "utf8",
  );
  await appendHeartbeatHistory(ctx.config, {
    timestamp: ctx.nowIso,
    trigger: ctx.trigger,
    outcome: result.outcome,
    summary: result.summary,
    ...(result.messageId === undefined ? {} : { messageId: result.messageId }),
  });
  return result;
}

function isSilentResponse(text: string): boolean {
  const cleaned = text.trim();
  return (
    cleaned === "" ||
    cleaned === "[SILENT]" ||
    cleaned.startsWith("[SILENT]") ||
    /^all clear\.?$/iu.test(cleaned)
  );
}

async function buildHeartbeatPrompt(
  config: IrisDaemonConfig,
  store: FileSqliteSessionStore,
  trigger: "scheduled" | "manual",
): Promise<string> {
  const transcriptPath = path.join(config.chatsDir, "home", "transcript.md");
  const notifiedFile = path.join(
    config.workspaceDir,
    "heartbeat-notified.json",
  );
  const [rules, prefs, rawTranscript, notifiedJson] = await Promise.all([
    store.readPromptDoc("HEARTBEAT.md"),
    store.readPromptDoc("PROACTIVE_PREFERENCES.md"),
    readFile(transcriptPath, "utf8").catch(() => ""),
    readFile(notifiedFile, "utf8").catch(() => "{}"),
  ]);
  const recentHome = rawTranscript.slice(-2800).trim();
  const nowPt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date());

  return [
    `Current Pacific time: ${nowPt}. Trigger: ${trigger}.`,
    "You are running Iris's proactive heartbeat check on `jobs` (strictly read-only — never send messages, modify calendar/mail/tasks, or delete anything).",
    `Read \`${config.irisHome}/skills/heartbeat-triage.md\` if needed. Use bare brokered CLI names on PATH (\`msgs\`, \`mail\`, \`cal\`, \`facet\`, \`contacts\`).`,
    `Dedup state lives at \`${notifiedFile}\` (current contents: \`${notifiedJson.trim().slice(0, 800)}\`). If you surface any new item, update that JSON file so future ticks don't repeat it.`,
    "If nothing qualifies under HEARTBEAT.md and PROACTIVE_PREFERENCES.md, reply with literally `[SILENT]` and nothing else.",
    "",
    "--- HEARTBEAT.md ---",
    rules.trim(),
    ...(prefs.trim() === ""
      ? []
      : ["", "--- PROACTIVE_PREFERENCES.md ---", prefs.trim()]),
    ...(recentHome === ""
      ? []
      : [
          "",
          "--- Recent Iris Home transcript (do not repeat items already mentioned) ---",
          recentHome,
        ]),
  ].join("\n");
}

async function appendHomeHeartbeatReply(
  store: FileSqliteSessionStore,
  result: DelegateAskResult,
  text: string,
  markUnread: boolean,
): Promise<string> {
  const home = store.getSession("home");
  if (home === null) throw new Error("Home session missing");
  const { messages } = await store.loadSessionState("home");
  const seq = store.nextSeq("home");
  const now = new Date().toISOString();
  const msgId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const message: IrisMessage = {
    id: msgId,
    localKey: msgId,
    sessionId: "home",
    parentMessageId: messages.at(-1)?.id ?? null,
    role: "assistant",
    source: "heartbeat",
    status: "complete",
    createdAt: now,
    updatedAt: now,
    seq,
    parts: [{ type: "text", partId: `txt-${msgId}`, text, state: "done" }],
    metadata: {
      modelId: result.modelId,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    },
  };
  await store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: "home",
    timestamp: now,
    type: "message_created",
    message,
  });
  const latestHome = store.getSession("home") ?? home;
  if (markUnread) {
    await store.saveSessionMeta({
      ...latestHome,
      unreadCount: latestHome.unreadCount + 1,
      lastReadSeq:
        latestHome.unreadCount > 0 ? latestHome.lastReadSeq : home.lastSeq,
      updatedAt: now,
    });
  }
  return msgId;
}

async function finalizeHeartbeatResult(
  ctx: TickContext,
  store: FileSqliteSessionStore,
  result: DelegateAskResult,
): Promise<HeartbeatTickResult> {
  if (!result.ok) {
    return persistTickOutcome(ctx, {
      ran: true,
      outcome: "error",
      summary: result.error ?? "Heartbeat check failed",
    });
  }
  if (isSilentResponse(result.text)) {
    const clearText = "All clear — nothing needs attention right now.";
    const messageId =
      ctx.trigger === "manual"
        ? await appendHomeHeartbeatReply(store, result, clearText, false)
        : undefined;
    return persistTickOutcome(ctx, {
      ran: true,
      outcome: "silent",
      summary: "All clear",
      ...(messageId === undefined ? {} : { messageId }),
    });
  }
  const trimmed = result.text.trim();
  const messageId = await appendHomeHeartbeatReply(
    store,
    result,
    trimmed,
    true,
  );
  return persistTickOutcome(ctx, {
    ran: true,
    outcome: "notified",
    summary: trimmed.slice(0, 140),
    messageId,
  });
}

export async function runHeartbeatTick(options: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly runner: FreeHandGatewayRunner;
  readonly force: boolean;
  readonly trigger: "scheduled" | "manual";
  readonly now?: Date;
}): Promise<HeartbeatTickResult> {
  const { config, store, runner, force, trigger } = options;
  const now = options.now ?? new Date();
  const ctx: TickContext = {
    config,
    prev: await readHeartbeatStatus(config),
    nowIso: now.toISOString(),
    trigger,
  };

  if (!force && !isWithinHeartbeatHours(now)) {
    return persistTickOutcome(
      ctx,
      { ran: false, outcome: "quiet_hours", summary: "Quiet hours" },
      "Outside 08:30–22:00 PT quiet window",
    );
  }

  const digestHash = await computeHeartbeatDigestHash(
    config,
    store.photon.listLinePhones(),
  );
  const digestPath = runFile(config, "heartbeat-digest.sha256");
  const prevHash = await readFile(digestPath, "utf8")
    .then((s) => s.trim())
    .catch(() => "");

  if (!force && prevHash !== "" && digestHash === prevHash) {
    return persistTickOutcome(
      ctx,
      { ran: false, outcome: "unchanged", summary: "No change" },
      "No change in personal data snapshot ($0.00)",
    );
  }

  const prompt = await buildHeartbeatPrompt(config, store, trigger);
  const result = await runner.runDelegated({
    sessionId: "home",
    prompt,
    maxSteps: 10,
    depth: 1,
    workload: "iris.heartbeat",
    instructions: HEARTBEAT_SYSTEM_INSTRUCTIONS,
  });

  const outcome = await finalizeHeartbeatResult(ctx, store, result);
  if (result.ok) {
    await mkdir(config.runDir, { recursive: true });
    await writeFile(digestPath, `${digestHash}\n`, "utf8");
  }
  return outcome;
}
