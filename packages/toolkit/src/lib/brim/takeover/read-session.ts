import type { HistoryPaths } from "#lib/history/paths.ts";
import type {
  HistoryMessage,
  HistorySource,
  HistorySourceName,
} from "#lib/history/types.ts";
import { TakeoverError } from "./errors.ts";
import {
  providerForHistorySource,
  takeoverDisplayName,
  type BrimProviderId,
} from "./providers.ts";
import {
  readRecordMessages,
  type SessionCandidate,
} from "./resolve-sources.ts";

export type ResolvedTakeoverSession = {
  readonly sourceProvider: BrimProviderId;
  readonly sourceDisplayName: string;
  readonly historySource: HistorySourceName;
  readonly historyId: number | null;
  readonly sourceId: string;
  readonly title: string;
  readonly cwd: string;
  readonly gitBranch: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly rawTranscriptPath: string;
  readonly messages: readonly HistoryMessage[];
};

export type SessionReadOptions = {
  readonly resolvedCwd: string;
  readonly historyPaths: HistoryPaths;
  readonly sources?: readonly HistorySource[];
};

/** The first ranked candidate whose raw transcript is still readable. */
export async function firstReadableSession(
  options: SessionReadOptions & {
    readonly ranked: readonly SessionCandidate[];
  },
): Promise<ResolvedTakeoverSession> {
  for (const candidate of options.ranked) {
    const messages = await readRecordMessages(
      candidate.record,
      options.historyPaths,
      options.sources,
    );
    const sourceProvider = providerForHistorySource(candidate.source);
    if (messages === null || sourceProvider === null) {
      continue;
    }
    return {
      sourceProvider,
      sourceDisplayName: takeoverDisplayName(sourceProvider),
      historySource: candidate.source,
      historyId: candidate.historyId,
      sourceId: candidate.sourceId,
      title: candidate.title,
      cwd: options.resolvedCwd,
      gitBranch: candidate.gitBranch,
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
      rawTranscriptPath: candidate.path,
      messages,
    };
  }
  throw new TakeoverError(
    `Found session metadata in ${options.resolvedCwd}, but none had a readable raw transcript on disk.`,
  );
}
