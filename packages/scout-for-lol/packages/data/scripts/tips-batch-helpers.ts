// Internal helpers for tips-batch.ts: token accounting, search-evidence
// extraction, and worst-case spend estimation.

import {
  type BatchRawBlock,
  type BatchRequest,
  type BatchUsage,
  batchCostUsd,
} from "@shepherdjerred/llm-runtime/batch";
import { tokenUpperBound } from "#src/tips/model.ts";

/** Characters per input token measured on these prompts, padded for safety. */
const CHARS_PER_TOKEN = 1.3;
/** Input tokens one dynamic-filtering search adds (measured: a search request read 37,579 input tokens against 13,266 for the basic tool). */
const SEARCH_TOKEN_ALLOWANCE = 40_000;

export const NO_TOKENS: BatchUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cacheWriteByTtl: {},
};

export function addTokens(left: BatchUsage, right: BatchUsage): BatchUsage {
  const byTtl: BatchUsage["cacheWriteByTtl"] = { ...left.cacheWriteByTtl };
  for (const [ttl, count] of Object.entries(right.cacheWriteByTtl)) {
    if (ttl === "5m" || ttl === "1h") {
      byTtl[ttl] = (byTtl[ttl] ?? 0) + count;
    }
  }
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    cacheWriteByTtl: byTtl,
    webSearchRequests:
      (left.webSearchRequests ?? 0) + (right.webSearchRequests ?? 0),
  };
}

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectStrings(item));
  }
  return value !== null && typeof value === "object"
    ? Object.values(value).flatMap((item) => collectStrings(item))
    : [];
}

function collectPairFields(
  items: readonly unknown[],
  textKey: string,
  urls: string[],
  texts: string[],
): void {
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const url: unknown = Reflect.get(item, "url");
    const text: unknown = Reflect.get(item, textKey);
    if (typeof url === "string") {
      urls.push(url);
    }
    if (typeof text === "string") {
      texts.push(text);
    }
  }
}

/** Everything a response's search blocks reveal: result URLs, and the text the model read (titles, citations, filtered excerpts). */
export function searchEvidence(blocks: readonly BatchRawBlock[]): {
  urls: string[];
  texts: string[];
} {
  const urls: string[] = [];
  const texts: string[] = [];
  for (const block of blocks) {
    const type = block["type"];
    if (type === "web_search_tool_result" && Array.isArray(block["content"])) {
      collectPairFields(block["content"], "title", urls, texts);
    } else if (
      typeof type === "string" &&
      type !== "web_search_tool_result" &&
      type.endsWith("_tool_result")
    ) {
      // Dynamic filtering runs code over the results; its output is what the model read.
      texts.push(...collectStrings(block["content"]));
    } else if (type === "text" && Array.isArray(block["citations"])) {
      collectPairFields(block["citations"], "cited_text", urls, texts);
    }
  }
  return { urls, texts };
}

/** The most a request can cost: every input token written to the cache at its premium, the output at the cap. */
export function worstCaseUsd(
  request: BatchRequest,
  writeFactor: number,
): number {
  const chars =
    tokenUpperBound(JSON.stringify(request.system ?? "")) +
    tokenUpperBound(JSON.stringify(request.messages));
  const searches = (request.tools ?? []).reduce(
    (sum, tool) => sum + ("maxUses" in tool ? (tool.maxUses ?? 0) : 0),
    0,
  );
  return batchCostUsd(request.model, {
    ...NO_TOKENS,
    inputTokens:
      Math.ceil((chars / CHARS_PER_TOKEN) * writeFactor) +
      searches * SEARCH_TOKEN_ALLOWANCE,
    outputTokens: request.maxTokens,
    webSearchRequests: searches,
  });
}
