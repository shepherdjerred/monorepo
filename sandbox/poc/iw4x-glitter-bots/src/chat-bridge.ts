import { open, stat } from "node:fs/promises";
import { generateText } from "ai";
import type { GlitterContextBundle } from "../../../../packages/glitter-context/src/index.ts";
import {
  assertModelId,
  getModel,
  requireNativeRoute,
  type ModelEntry,
} from "../../../../packages/llm-models/src/index.ts";
import {
  createLlmRuntime,
  mergeProviderOptions,
  providerCredentialsFromEnv,
  reasoningProviderOptions,
  type LlmRuntime,
} from "../../../../packages/llm-runtime/src/index.ts";
import {
  createRateLimiter,
  parseGamesLogLine,
  selectRespondingBot,
} from "./log-parser.ts";
import { sendRconCommand } from "./rcon.ts";
import { sanitizeIw4xChatLine } from "./sanitize.ts";
import type { GlitterBotPersona } from "./schema.ts";

export const BRIDGE_MODEL_ID = "gpt-6-luna";
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_PER_USER_COOLDOWN_MS = 12_000;
const DEFAULT_GLOBAL_COOLDOWN_MS = 5000;
const MAX_REPLY_WORDS = 15;
const MAX_HISTORY_ENTRIES = 12;

export type ChatHistoryEntry = {
  speaker: string;
  text: string;
  isBot: boolean;
};

export type BuildBotReplyPromptOptions = {
  persona: GlitterBotPersona;
  speakerName: string;
  message: string;
  recentHistory?: readonly ChatHistoryEntry[];
  contextBundle?: GlitterContextBundle;
};

export type BuiltBotReplyPrompt = {
  instructions: string;
  input: string;
};

export type GenerateLiveBotReplyOptions = BuildBotReplyPromptOptions & {
  runtime: LlmRuntime;
  model?: string;
};

export type ChatBridgeEvent =
  | { kind: "started"; logPath: string; initialOffset: number }
  | {
      kind: "replied";
      speakerName: string;
      botName: string;
      reply: string;
    }
  | { kind: "error"; message: string };

export type ChatBridgeConfig = {
  logPath: string;
  host: string;
  port: number;
  rconPassword: string;
  personas: readonly GlitterBotPersona[];
  contextBundle?: GlitterContextBundle;
  runtime?: LlmRuntime;
  pollIntervalMs?: number;
  perUserCooldownMs?: number;
  globalCooldownMs?: number;
  model?: string;
  onEvent?: (event: ChatBridgeEvent) => void;
};

export type ChatBridgeHandle = {
  stop: () => void;
};

export function getBridgeModel(modelId: string = BRIDGE_MODEL_ID): ModelEntry {
  assertModelId(modelId);
  const entry = getModel(modelId);
  if (entry === undefined) {
    throw new Error(
      `Model "${modelId}" not found in @shepherdjerred/llm-models`,
    );
  }
  return entry;
}

export function createGlitterLlmRuntime(): LlmRuntime {
  return createLlmRuntime({
    service: "iw4x-glitter-bots",
    appName: "iw4x-glitter-bots",
    credentials: providerCredentialsFromEnv(),
  });
}

function formatSummary(summary: string | readonly string[]): string {
  return typeof summary === "string" ? summary : summary.join(" ");
}

export function buildBotReplyPrompt(
  options: BuildBotReplyPromptOptions,
): BuiltBotReplyPrompt {
  const {
    persona,
    speakerName,
    message,
    recentHistory = [],
    contextBundle,
  } = options;
  const styleContext = contextBundle?.getStylePromptContext(persona.id);
  const friendContext = contextBundle?.getFriendContext({
    message,
    references: [persona.id, speakerName],
    characterBudget: 1600,
    maxLoreSections: 2,
  });

  const instructionParts: string[] = [
    `You are roleplaying as ${persona.botName} (${persona.id}) in a Call of Duty: Modern Warfare 2 (IW4x) lobby chat.`,
    `Archetype: ${persona.archetype}`,
    "Hard rules:",
    `- Reply in ${String(MAX_REPLY_WORDS)} words or fewer as a single short in-game chat line.`,
    "- Use plain printable ASCII characters only (no emojis, no unicode punctuation, no markdown).",
    "- Do NOT wrap your reply in quotation marks or prefix it with your name.",
    "- Sound natural, casual, and faithful to the voice markers below.",
    "- This is a private close-friends 2009 MW2 lobby: unfiltered cursing, vulgar trash talk, and absurd friend-group roasts are encouraged whenever they fit the persona (do NOT sanitize into polite corporate speak).",
    "- For Gex/Aaron specifically: go loud, vulgar, and unhinged with rapid-fire trash talk (e.g. 'Are you fucking my dick right now', 'Are you fucking shitting me man??!', 'I am starting to get very angry...', 'GET FUCKED', 'GOOD FACKIN MORNING', 'I DON'T HAVE AN ACCENT', 'Stay beastly.').",
  ];

  if (styleContext !== undefined) {
    instructionParts.push(
      `Summary: ${formatSummary(styleContext.summary)}`,
      `Voice: ${styleContext.voice.slice(0, 6).join("; ")}`,
      `Style markers: ${styleContext.style_markers.slice(0, 6).join("; ")}`,
      `Humor/tone: ${styleContext.humor_or_tone.slice(0, 5).join("; ")}`,
      `How to mimic: ${styleContext.how_to_mimic.slice(0, 5).join("; ")}`,
      `Example messages: ${styleContext.sample_messages.slice(0, 6).join(" / ")}`,
    );
  }

  if (
    friendContext !== undefined &&
    friendContext.contextText.trim().length > 0
  ) {
    instructionParts.push(
      `Friend-group context:\n${friendContext.contextText}`,
    );
  }

  const inputLines: string[] = [];
  if (recentHistory.length > 0) {
    inputLines.push("Recent lobby chat:");
    for (const entry of recentHistory.slice(-8)) {
      inputLines.push(`${entry.speaker}: ${entry.text}`);
    }
    inputLines.push("");
  }
  inputLines.push(`New message from ${speakerName}: ${message}`);
  inputLines.push(`Write ${persona.botName}'s short reply:`);

  return {
    instructions: instructionParts.join("\n"),
    input: inputLines.join("\n"),
  };
}

function clampToMaxWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/u).filter((word) => word.length > 0);
  return words.length <= maxWords
    ? words.join(" ")
    : words.slice(0, maxWords).join(" ");
}

export function cleanModelReply(raw: string): string {
  const unquoted = raw.trim().replaceAll(/^["']+|["']+$/gu, "");
  const sanitized = sanitizeIw4xChatLine(unquoted);
  return clampToMaxWords(sanitized, MAX_REPLY_WORDS);
}

export async function generateLiveBotReply(
  options: GenerateLiveBotReplyOptions,
): Promise<string> {
  const modelId = options.model ?? BRIDGE_MODEL_ID;
  getBridgeModel(modelId);

  const { provider } = requireNativeRoute(modelId, "language");
  const prompt = buildBotReplyPrompt(options);
  const callOpts = options.runtime.callOptions({
    workload: "iw4x-glitter-chat",
    model: modelId,
  });
  const providerOptions = mergeProviderOptions(
    callOpts.providerOptions,
    reasoningProviderOptions(provider, modelId, "none"),
  );
  const result = await generateText({
    model: options.runtime.languageModel(modelId),
    instructions: prompt.instructions,
    prompt: prompt.input,
    maxOutputTokens: 200,
    ...callOpts,
    ...(providerOptions === undefined ? {} : { providerOptions }),
  });

  return cleanModelReply(result.text);
}

async function getInitialFileSize(filePath: string): Promise<number> {
  try {
    const info = await stat(filePath);
    return info.size;
  } catch {
    return 0;
  }
}

async function readAppendedBytes(
  filePath: string,
  offset: number,
): Promise<{ nextOffset: number; text: string }> {
  let fileSize: number;
  try {
    const info = await stat(filePath);
    fileSize = info.size;
  } catch {
    return { nextOffset: offset, text: "" };
  }

  const readStart = fileSize < offset ? 0 : offset;
  const bytesToRead = fileSize - readStart;
  if (bytesToRead <= 0) {
    return { nextOffset: readStart, text: "" };
  }

  const handle = await open(filePath, "r");
  try {
    const buffer = new Uint8Array(bytesToRead);
    const { bytesRead } = await handle.read(buffer, 0, bytesToRead, readStart);
    const text = new TextDecoder().decode(buffer.subarray(0, bytesRead));
    return { nextOffset: readStart + bytesRead, text };
  } finally {
    await handle.close();
  }
}

function escapeRconDvarValue(value: string): string {
  return value.replaceAll('"', "'").replaceAll(";", ",");
}

function trackActiveBotsFromEvent(
  parsed: ReturnType<typeof parseGamesLogLine>,
  activeBotNames: Set<string>,
): void {
  if (parsed.kind === "join" && parsed.isBot) {
    activeBotNames.add(parsed.playerName);
    return;
  }
  if (parsed.kind === "kill") {
    if (parsed.attackerIsBot) {
      activeBotNames.add(parsed.attackerName);
    }
    if (parsed.victimIsBot) {
      activeBotNames.add(parsed.victimName);
    }
    return;
  }
  if (parsed.kind === "chat" && parsed.isBot) {
    activeBotNames.add(parsed.playerName);
  }
}

export async function startChatBridge(
  config: ChatBridgeConfig,
): Promise<ChatBridgeHandle> {
  const modelId = config.model ?? BRIDGE_MODEL_ID;
  getBridgeModel(modelId);
  const runtime = config.runtime ?? createGlitterLlmRuntime();

  const pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const rateLimiter = createRateLimiter({
    perUserMs: config.perUserCooldownMs ?? DEFAULT_PER_USER_COOLDOWN_MS,
    globalMs: config.globalCooldownMs ?? DEFAULT_GLOBAL_COOLDOWN_MS,
  });

  let offset = await getInitialFileSize(config.logPath);
  let remainder = "";
  let stopped = false;
  let polling = false;

  const activeBotNames = new Set<string>();
  const recentHistory: ChatHistoryEntry[] = [];

  const pushHistory = (entry: ChatHistoryEntry): void => {
    recentHistory.push(entry);
    if (recentHistory.length > MAX_HISTORY_ENTRIES) {
      recentHistory.shift();
    }
  };

  const handleLogLine = async (line: string): Promise<void> => {
    const parsed = parseGamesLogLine(line);
    trackActiveBotsFromEvent(parsed, activeBotNames);

    if (parsed.kind !== "chat") {
      return;
    }

    pushHistory({
      speaker: parsed.playerName,
      text: parsed.message,
      isBot: parsed.isBot,
    });

    // Never reply to bots (prevents infinite bot-to-bot LLM loops).
    if (parsed.isBot || parsed.message.trim().length === 0) {
      return;
    }

    const userKey = parsed.guid.length > 0 ? parsed.guid : parsed.playerName;
    if (!rateLimiter.tryAcquire(userKey)) {
      return;
    }

    const bot = selectRespondingBot(
      parsed.message,
      config.personas,
      activeBotNames.size > 0 ? activeBotNames : undefined,
    );
    if (bot === undefined) {
      return;
    }

    const reply = await generateLiveBotReply({
      persona: bot,
      speakerName: parsed.playerName,
      message: parsed.message,
      recentHistory,
      ...(config.contextBundle === undefined
        ? {}
        : { contextBundle: config.contextBundle }),
      runtime,
      model: modelId,
    });

    if (reply.length === 0) {
      return;
    }

    const dvarPayload = escapeRconDvarValue(`${bot.botName}|${reply}`);
    await sendRconCommand({
      host: config.host,
      port: config.port,
      password: config.rconPassword,
      command: `set glitter_say "${dvarPayload}"`,
    });

    config.onEvent?.({
      kind: "replied",
      speakerName: parsed.playerName,
      botName: bot.botName,
      reply,
    });
  };

  const pollOnce = async (): Promise<void> => {
    if (stopped || polling) {
      return;
    }
    polling = true;
    try {
      const { nextOffset, text } = await readAppendedBytes(
        config.logPath,
        offset,
      );
      offset = nextOffset;
      if (text.length === 0) {
        return;
      }

      const combined = remainder + text;
      const lines = combined.split("\n");
      remainder = lines.pop() ?? "";

      for (const line of lines) {
        try {
          await handleLogLine(line);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          config.onEvent?.({ kind: "error", message });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      config.onEvent?.({ kind: "error", message });
    } finally {
      polling = false;
    }
  };

  config.onEvent?.({
    kind: "started",
    logPath: config.logPath,
    initialOffset: offset,
  });

  const timer = setInterval(() => {
    void pollOnce();
  }, pollIntervalMs);

  return {
    stop(): void {
      stopped = true;
      clearInterval(timer);
    },
  };
}
