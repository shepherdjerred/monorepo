import type { HistoryPaths } from "#lib/history/paths.ts";
import { firstText } from "#lib/history/sources-shared.ts";
import { findCodexThread } from "#lib/history/sources/codex-state.ts";
import { TakeoverError } from "./errors.ts";
import type { BrimProviderId } from "./providers.ts";
import {
  firstReadableSession,
  type ResolvedTakeoverSession,
  type SessionReadOptions,
} from "./read-session.ts";
import {
  trimTrailingSeparators,
  type SessionCandidate,
} from "./resolve-sources.ts";
import type { InspectedTerminal } from "./terminal.ts";

/**
 * The session a terminal's command line names outright (`codex … resume
 * <id>`). Returns null when the terminal names no session, or when `--from`
 * asks for a different provider than the one the id belongs to. A named
 * session that Codex's thread history does not hold is an error: falling
 * back to workspace matching could hand off a different conversation.
 */
async function pinnedTerminalCandidate(options: {
  readonly terminal: InspectedTerminal | null;
  readonly effectiveProvider: BrimProviderId | null;
  readonly historyPaths: HistoryPaths;
  /** The workspace only when Codex state records no cwd for the thread. */
  readonly resolvedCwd: string;
}): Promise<SessionCandidate | null> {
  const { terminal } = options;
  const threadId = terminal?.agentSessionId ?? null;
  if (
    terminal === null ||
    threadId === null ||
    terminal.sourceProvider !== "codex" ||
    options.effectiveProvider !== "codex"
  ) {
    return null;
  }
  const thread = await findCodexThread(options.historyPaths, threadId);
  if (thread === null) {
    throw new TakeoverError(
      `Terminal ${terminal.address} is resuming Codex session ${threadId}, but no Codex thread history under ${options.historyPaths.codexDir} holds it.`,
    );
  }
  const sourceId = `${thread.filePath}:${threadId}`;
  const title = firstText(thread.title ?? "", `Codex session ${threadId}`);
  const workspace = thread.cwd ?? options.resolvedCwd;
  const createdAt = new Date(thread.item.createdAtMs).toISOString();
  const updatedAt = new Date(thread.item.updatedAtMs).toISOString();
  return {
    historyId: null,
    source: "codex",
    sourceId,
    title,
    path: thread.filePath,
    workspace,
    gitBranch: thread.gitBranch,
    createdAt,
    updatedAt,
    openingPromptHash: null,
    record: {
      id: 0,
      source: "codex",
      sourceId,
      title,
      path: thread.filePath,
      workspace,
      agent: "Codex",
      createdAt,
      updatedAt,
      excerpt: null,
    },
  };
}

/**
 * Resolves the pinned session, or null when the terminal names none. The
 * thread's recorded cwd is its workspace, even when the terminal's cwd is
 * missing or differs (`codex -C <dir> resume <id>`); an explicit --cwd still
 * wins.
 */
export async function resolvePinnedSession(options: {
  readonly terminal: InspectedTerminal | null;
  readonly explicitCwd: string | undefined;
  readonly effectiveProvider: BrimProviderId | null;
  readonly readOptions: SessionReadOptions;
}): Promise<ResolvedTakeoverSession | null> {
  const { readOptions } = options;
  const pinned = await pinnedTerminalCandidate({
    terminal: options.terminal,
    effectiveProvider: options.effectiveProvider,
    historyPaths: readOptions.historyPaths,
    resolvedCwd: readOptions.resolvedCwd,
  });
  return pinned === null
    ? null
    : firstReadableSession({
        ...readOptions,
        ranked: [pinned],
        resolvedCwd: trimTrailingSeparators(
          options.explicitCwd ?? pinned.workspace,
        ),
      });
}
