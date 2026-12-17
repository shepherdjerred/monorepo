import type {
  AgentTranscriptOutput,
  DiscoverHit,
  TranscriptMessage,
} from "#shared/contract.ts";
import { transcriptDiscoverHit } from "#domain/transcript-agent.ts";

export const PLAN_BLOB_PREFIX = "plans/v1/";

export type TranscriptLookup = {
  readonly sessionId?: string | undefined;
  readonly brimSessionId?: string | undefined;
  readonly source?: string | undefined;
  readonly limit: number;
  readonly offset: number;
};

export type AgentsArchive = {
  readonly searchTranscripts: (
    query: string,
    limit: number,
    agentKeys?: readonly string[],
  ) => Promise<DiscoverHit[]>;
  readonly getTranscript: (
    lookup: TranscriptLookup,
  ) => Promise<AgentTranscriptOutput>;
  readonly readPlanContent: (s3Key: string) => Promise<string | null>;
  readonly close: () => void;
};

export function validatePlanS3Key(s3Key: string): void {
  if (
    !s3Key.startsWith(PLAN_BLOB_PREFIX) ||
    s3Key.includes("..") ||
    s3Key.includes("\u0000")
  ) {
    throw new Error(
      `Invalid plan S3 key: must start with ${PLAN_BLOB_PREFIX} without traversal`,
    );
  }
}

export type FixtureTranscriptRecord = {
  readonly sessionId: string;
  readonly brimSessionId?: string | undefined;
  readonly source: string;
  readonly title: string;
  readonly workspace: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: readonly TranscriptMessage[];
};

export function createMemoryArchive(options?: {
  readonly planContents?: ReadonlyMap<string, string>;
  readonly transcripts?: readonly FixtureTranscriptRecord[];
}): AgentsArchive {
  const transcripts = options?.transcripts ?? [];
  const planContents = options?.planContents ?? new Map<string, string>();

  return {
    searchTranscripts(query, limit, agentKeys): Promise<DiscoverHit[]> {
      const needle = query.toLowerCase();
      const hits: DiscoverHit[] = [];
      for (const item of transcripts) {
        const matchedMessage = item.messages.find((msg) =>
          msg.text.toLowerCase().includes(needle),
        );
        if (
          matchedMessage !== undefined ||
          item.title.toLowerCase().includes(needle) ||
          item.sessionId.toLowerCase().includes(needle)
        ) {
          hits.push(
            transcriptDiscoverHit({
              source: item.source,
              sourceId: item.sessionId,
              title: item.title,
              workspace: item.workspace,
              excerpt: matchedMessage?.text.slice(0, 200) ?? null,
              timestamp: item.updatedAt,
              agentKeys: agentKeys ?? [],
            }),
          );
        }
      }
      return Promise.resolve(hits.slice(0, limit));
    },
    getTranscript(lookup): Promise<AgentTranscriptOutput> {
      const match = transcripts.find((item) => {
        if (
          lookup.brimSessionId !== undefined &&
          (item.brimSessionId === lookup.brimSessionId ||
            item.sessionId === lookup.brimSessionId)
        ) {
          return true;
        }
        if (
          lookup.sessionId !== undefined &&
          item.sessionId === lookup.sessionId &&
          (lookup.source === undefined || item.source === lookup.source)
        ) {
          return true;
        }
        return false;
      });
      if (match === undefined) {
        return Promise.resolve({
          found: false,
          session: null,
          messages: [],
          totalMessages: 0,
          warnings: [],
        });
      }
      const page = match.messages.slice(
        lookup.offset,
        lookup.offset + lookup.limit,
      );
      return Promise.resolve({
        found: true,
        session: {
          id: null,
          source: match.source,
          sourceId: match.sessionId,
          title: match.title,
          workspace: match.workspace,
          createdAt: match.createdAt,
          updatedAt: match.updatedAt,
        },
        messages: [...page],
        totalMessages: match.messages.length,
        warnings: [],
      });
    },
    readPlanContent(s3Key): Promise<string | null> {
      validatePlanS3Key(s3Key);
      return Promise.resolve(planContents.get(s3Key) ?? null);
    },
    close() {
      // No external resources to close.
    },
  };
}
