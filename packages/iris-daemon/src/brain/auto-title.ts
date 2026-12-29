import type { AttachmentInput } from "@shepherdjerred/iris-protocol/sessions";
import { requireNativeRoute } from "@shepherdjerred/llm-models";
import {
  mergeProviderOptions,
  type LlmRuntime,
  type ProviderOptions,
} from "@shepherdjerred/llm-runtime";
import { generateText } from "ai";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const TITLE_SYSTEM_INSTRUCTIONS = `You name personal assistant chat threads.
Write a concise, natural 3 to 6 word title (maximum 56 characters) summarizing the user's request or pasted document.
Rules:
- Output ONLY the title text on a single line.
- No quotes, no markdown, no bullets, no trailing period, no "Title:" prefix.
- Prefer specific nouns (e.g. "Capital One Cash Advance Settlement", "Home Assistant Garage Automation", "Flight Options to Tokyo").`;

const MAX_PROMPT_HEAD_CHARS = 1000;
const MAX_PROMPT_TAIL_CHARS = 600;
const MAX_TITLE_CHARS = 56;
const AUTO_TITLE_TIMEOUT_MS = 12_000;

export function buildAutoTitlePrompt(
  userText: string,
  attachments: readonly AttachmentInput[],
): string | null {
  const cleaned = userText.trim();
  const sections: string[] = [];

  if (cleaned !== "") {
    const excerpt =
      cleaned.length <= MAX_PROMPT_HEAD_CHARS + MAX_PROMPT_TAIL_CHARS + 32
        ? cleaned
        : `${cleaned.slice(0, MAX_PROMPT_HEAD_CHARS)}\n...\n${cleaned.slice(-MAX_PROMPT_TAIL_CHARS)}`;
    sections.push(`User message:\n${excerpt}`);
  }

  if (attachments.length > 0) {
    const list = attachments
      .slice(0, 4)
      .map((a) => `${a.name} (${a.mediaType})`)
      .join(", ");
    sections.push(`Attachments: ${list}`);
  }

  return sections.length === 0 ? null : sections.join("\n\n");
}

function clampTitleWords(text: string): string {
  if (text.length <= MAX_TITLE_CHARS) return text;
  const slice = text.slice(0, MAX_TITLE_CHARS);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= 20) return slice.slice(0, lastSpace).trim();
  return slice.trim();
}

export function sanitizeAutoTitle(raw: string): string | null {
  const firstLine =
    raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine === "") return null;

  const cleaned = firstLine
    .replace(/^#+\s*/u, "")
    .replace(/^(?:chat\s+)?title\s*:\s*/iu, "")
    .replaceAll(/[*_`]/gu, "")
    .replaceAll(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
    .replaceAll(/\s+/gu, " ")
    .replace(/[.!?]+$/u, "")
    .trim();

  if (cleaned.length < 2 || cleaned.toLowerCase() === "new chat") {
    return null;
  }
  const clamped = clampTitleWords(cleaned);
  return clamped.length < 2 ? null : clamped;
}

function buildFastTitleProviderOptions(modelId: string): ProviderOptions {
  const { provider } = requireNativeRoute(modelId, "language");
  if (provider === "openai") return { openai: { reasoningEffort: "low" } };
  if (provider === "anthropic") return { anthropic: { effort: "low" } };
  return { google: { thinkingConfig: { thinkingLevel: "low" } } };
}

export type AutoTitleRequest = {
  readonly sessionId: string;
  readonly placeholderTitle: string;
  readonly userText: string;
  readonly attachments: readonly AttachmentInput[];
};

async function generateAndSaveTopicTitle(
  input: AutoTitleRequest & {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly llm: LlmRuntime;
  },
): Promise<string | null> {
  if (input.config.fixtureMode) return null;
  const prompt = buildAutoTitlePrompt(input.userText, input.attachments);
  if (prompt === null) return null;

  const modelId = input.config.defaultFastModel;
  const baseCallOpts = input.llm.callOptions({
    workload: "iris.autotitle",
    model: modelId,
  });
  const providerOptions = mergeProviderOptions(
    baseCallOpts.providerOptions,
    buildFastTitleProviderOptions(modelId),
  );

  const result = await generateText({
    model: input.llm.languageModel(modelId),
    instructions: TITLE_SYSTEM_INSTRUCTIONS,
    prompt,
    maxOutputTokens: 200,
    abortSignal: AbortSignal.timeout(AUTO_TITLE_TIMEOUT_MS),
    ...baseCallOpts,
    ...(providerOptions === undefined ? {} : { providerOptions }),
  });

  const title = sanitizeAutoTitle(result.text);
  if (title === null || title === input.placeholderTitle) return null;

  // Re-read latest metadata so we never overwrite a manual rename or deleted topic.
  const latest = input.store.getSession(input.sessionId);
  if (latest?.kind !== "topic" || latest.title !== input.placeholderTitle) {
    return null;
  }

  const now = new Date().toISOString();
  await input.store.saveSessionMeta({
    ...latest,
    title,
    updatedAt: now,
  });
  await input.store.appendEvent({
    seq: input.store.nextSeq(input.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.sessionId,
    timestamp: now,
    type: "session_title_updated",
    title,
  });
  return title;
}

async function runTopicAutoTitleSafely(
  input: AutoTitleRequest & {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly getRuntime: () => LlmRuntime;
  },
): Promise<void> {
  try {
    await generateAndSaveTopicTitle({
      ...input,
      llm: input.getRuntime(),
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[iris] auto-title failed for ${input.sessionId}: ${msg}`);
  }
}

export function launchTopicAutoTitle(
  input: AutoTitleRequest & {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly getRuntime: () => LlmRuntime;
  },
): void {
  if (input.config.fixtureMode) return;
  void runTopicAutoTitleSafely(input);
}
