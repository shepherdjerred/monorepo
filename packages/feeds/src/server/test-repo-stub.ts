import type {
  CreateUserFeedBody,
  RetentionRunResult,
} from "@shepherdjerred/feeds/shared/contract.ts";
import type { SyncFeedsRepository } from "./test-async-repository.ts";
import type { RetentionExecutionInput, StoredFeed } from "./types.ts";

export function createStubReaderSessions(): Pick<
  SyncFeedsRepository,
  | "syncReaderCredentialFingerprint"
  | "createReaderSession"
  | "validateReaderSession"
> {
  const sessions = new Map<string, { username: string; expiresAt: number }>();
  let credentialFingerprint: string | undefined;

  return {
    syncReaderCredentialFingerprint: (fingerprint) => {
      if (credentialFingerprint !== fingerprint) {
        sessions.clear();
        credentialFingerprint = fingerprint;
      }
    },
    createReaderSession: (input) => {
      sessions.set(input.tokenSha256, {
        username: input.username,
        expiresAt: input.nowSeconds + input.ttlSeconds,
      });
    },
    validateReaderSession: (tokenSha256, nowSeconds) => {
      const session = sessions.get(tokenSha256);
      return session !== undefined && session.expiresAt > nowSeconds
        ? { username: session.username }
        : undefined;
    },
  };
}

export function buildStubUserFeedRecord(
  id: number,
  categoryId: number,
  body: CreateUserFeedBody,
): StoredFeed {
  return {
    id,
    url: body.url,
    title: body.title ?? body.url,
    categoryId,
    categoryLabel: body.category,
    htmlUrl: body.htmlUrl ?? null,
    description: null,
    source: "user",
    hidden: body.hidden,
    autoRead: body.autoRead ?? null,
    etag: null,
    lastModified: null,
    lastPolledAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    lastError: null,
    consecutiveFailures: 0,
    nextPollAfter: null,
  };
}

export function emptyRetentionResult(
  input: RetentionExecutionInput,
): RetentionRunResult {
  return {
    dryRun: input.dryRun,
    retentionDays: input.retentionDays,
    cutoffPublishedAt: Math.max(
      0,
      input.nowSeconds - input.retentionDays * 86_400,
    ),
    batchSize: input.batchSize,
    keepLatestPerFeed: input.keepLatestPerFeed,
    matchedCount: 0,
    deletedCount: 0,
    hasMore: false,
    sampleIds: [],
  };
}

export function createNoopConsoleQueries(
  countFeeds: () => {
    readonly totalFeeds: number;
    readonly codeFeeds: number;
    readonly userFeeds: number;
  },
): Pick<
  SyncFeedsRepository,
  | "summary"
  | "listCategories"
  | "listFeedsHealth"
  | "queryEntries"
  | "updateEntriesState"
  | "markAllRead"
> {
  return {
    summary: () => ({
      views: { unread: 0, all: 0, starred: 0, autoRead: 0 },
      categories: [],
      stats: {
        ...countFeeds(),
        failingFeeds: 0,
        lastPolledAt: null,
      },
    }),
    listCategories: () => [],
    listFeedsHealth: () => ({ feeds: [], categories: [] }),
    queryEntries: () => ({ items: [], totalMatching: 0, nextCursor: null }),
    updateEntriesState: () => 0,
    markAllRead: () => 0,
  };
}
