#!/usr/bin/env bun

/**
 * prepare-commit-msg hook that stamps an `Agent-Key: <key>` git trailer on
 * commits authored inside an agent session. Human commits exit 0 immediately
 * without modifying the commit message file.
 */

import { readFile, writeFile } from "node:fs/promises";
import {
  detectNativeSession,
  type AgentEnvironment,
} from "../../packages/agent-identity/src/detect.ts";

export const AGENT_KEY_TRAILER = "Agent-Key";

const SKIPPED_SOURCES = new Set(["merge", "squash"]);
const SCISSORS_LINE = /^# -{8,} >8 -{8,}$/u;
const TRAILER_LINE = /^[A-Za-z0-9-]+:/u;
const TRAILER_CONTINUATION_LINE = /^[ \t]+\S/u;
const AGENT_KEY_TRAILER_LINE = /^agent-key\s*:/iu;

function nonEmptySingleLine(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" || /[\r\n]/u.test(trimmed) ? undefined : trimmed;
}

/**
 * Resolves the canonical agent key for the current environment, or `null` for
 * human commits. Explicit `AGENT_KEY` / `TRACKER_ACTOR_KEY` wins when set to a
 * non-human key; otherwise native harness session variables are inspected via
 * `detectNativeSession`.
 */
export function resolveAgentKey(env: AgentEnvironment): string | null {
  const explicitKey =
    nonEmptySingleLine(env["AGENT_KEY"]) ??
    nonEmptySingleLine(env["TRACKER_ACTOR_KEY"]);
  if (explicitKey !== undefined) {
    return explicitKey.toLowerCase().startsWith("human:") ? null : explicitKey;
  }
  try {
    const session = detectNativeSession(env);
    return session === null
      ? null
      : (nonEmptySingleLine(`${session.harness}:${session.sessionId}`) ?? null);
  } catch {
    return null;
  }
}

function scanCommentBlockUpward(
  lines: readonly string[],
  startIndex: number,
  initialCommentStart: number,
): number {
  let commentStart = initialCommentStart;
  for (let cursor = startIndex; cursor >= 0; cursor -= 1) {
    const line = lines[cursor] ?? "";
    if (line.startsWith("#")) {
      commentStart = cursor;
    } else if (line.trim() !== "") {
      break;
    }
  }
  return commentStart;
}

function splitBodyAndCommentTail(lines: readonly string[]): {
  readonly bodyLines: string[];
  readonly commentTail: string[];
} {
  const scissorsIndex = lines.findIndex((line) => SCISSORS_LINE.test(line));
  const commentStart =
    scissorsIndex === -1
      ? scanCommentBlockUpward(lines, lines.length - 1, -1)
      : scanCommentBlockUpward(lines, scissorsIndex - 1, scissorsIndex);

  const rawBody =
    commentStart === -1 ? [...lines] : lines.slice(0, commentStart);
  const commentTail = commentStart === -1 ? [] : lines.slice(commentStart);

  while (rawBody.length > 0 && (rawBody.at(-1) ?? "").trim() === "") {
    rawBody.pop();
  }

  return { bodyLines: rawBody, commentTail };
}

function isTrailerParagraph(
  bodyLines: readonly string[],
  paragraphStart: number,
): boolean {
  // The subject paragraph (first paragraph) is never a trailer block.
  const hasPrecedingContent = bodyLines
    .slice(0, paragraphStart)
    .some((line) => line.trim() !== "");
  if (!hasPrecedingContent) return false;

  let seenTrailer = false;
  for (let index = paragraphStart; index < bodyLines.length; index += 1) {
    const line = bodyLines[index] ?? "";
    if (TRAILER_LINE.test(line)) {
      seenTrailer = true;
      continue;
    }
    if (seenTrailer && TRAILER_CONTINUATION_LINE.test(line)) {
      continue;
    }
    return false;
  }
  return seenTrailer;
}

/**
 * Pure helper that appends `Agent-Key: <agentKey>` as a git commit trailer.
 * Skips merge/squash commits, empty messages, and commits that already carry an
 * `Agent-Key:` trailer (case-insensitive). Preserves trailing `# ...` comments
 * and git verbose diff scissors blocks.
 */
export function appendAgentKeyTrailer(
  message: string,
  agentKey: string,
  source?: string,
): string {
  if (source !== undefined && SKIPPED_SOURCES.has(source)) return message;
  const normalizedKey = nonEmptySingleLine(agentKey);
  if (normalizedKey === undefined) return message;

  const lineEnding = message.includes("\r\n") ? "\r\n" : "\n";
  const normalized = message.replaceAll("\r\n", "\n");
  const rawLines = normalized.split("\n");
  // Drop the single trailing empty string caused by a terminal newline so line
  // counts match actual lines in the file.
  if (rawLines.length > 0 && rawLines.at(-1) === "") {
    rawLines.pop();
  }

  const { bodyLines, commentTail } = splitBodyAndCommentTail(rawLines);
  if (bodyLines.length === 0) return message;

  let lastBlankIndex = -1;
  for (let index = bodyLines.length - 1; index >= 0; index -= 1) {
    if ((bodyLines[index] ?? "").trim() === "") {
      lastBlankIndex = index;
      break;
    }
  }
  const lastParagraphStart = lastBlankIndex + 1;
  const hasTrailerBlock = isTrailerParagraph(bodyLines, lastParagraphStart);

  if (hasTrailerBlock) {
    const alreadyHasAgentKey = bodyLines
      .slice(lastParagraphStart)
      .some((line) => AGENT_KEY_TRAILER_LINE.test(line));
    if (alreadyHasAgentKey) return message;
  }

  const trailerLine = `${AGENT_KEY_TRAILER}: ${normalizedKey}`;
  const updatedBody = hasTrailerBlock
    ? [...bodyLines, trailerLine]
    : [...bodyLines, "", trailerLine];

  const outputLines =
    commentTail.length > 0 ? [...updatedBody, "", ...commentTail] : updatedBody;

  return `${outputLines.join(lineEnding)}${lineEnding}`;
}

export async function stampCommitMessageFile(
  commitMsgFile: string,
  source: string | undefined,
  env: AgentEnvironment = Bun.env,
): Promise<boolean> {
  const agentKey = resolveAgentKey(env);
  if (agentKey === null) return false;

  const rawMessage = await readFile(commitMsgFile, "utf8");
  const updatedMessage = appendAgentKeyTrailer(rawMessage, agentKey, source);
  if (updatedMessage === rawMessage) return false;

  await writeFile(commitMsgFile, updatedMessage, "utf8");
  return true;
}

if (import.meta.main) {
  const commitMsgFile = process.argv[2];
  const source = process.argv[3];
  if (commitMsgFile !== undefined && commitMsgFile !== "") {
    await stampCommitMessageFile(commitMsgFile, source, Bun.env);
  }
}
