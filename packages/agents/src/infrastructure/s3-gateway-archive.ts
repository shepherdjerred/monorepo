import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import {
  MAX_PLAN_CONTENT_BYTES,
  type AgentTranscriptOutput,
  type DiscoverHit,
} from "#shared/contract.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";
import {
  validatePlanS3Key,
  type AgentsArchive,
  type TranscriptLookup,
} from "#infrastructure/plan-store.ts";
import {
  buildTranscriptSearchHits,
  emptyTranscript,
  loadArchivedTranscript,
  queryGatewayTraces,
  type ArchiveRuntime,
} from "#infrastructure/s3-gateway-archive-helpers.ts";

const DEFAULT_ARCHIVE_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_TURNS = 50;
const DEFAULT_S3_REGION = "us-east-1";

export type S3GatewayArchiveConfig = {
  readonly s3: {
    readonly endpoint: string;
    readonly bucket: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly region?: string | undefined;
  };
  readonly gateway?:
    | {
        readonly adminUrl: string;
        readonly adminToken?: string | undefined;
      }
    | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxTurnsPerTranscript?: number | undefined;
};

export function createS3GatewayArchive(
  config: S3GatewayArchiveConfig,
): AgentsArchive {
  const region = config.s3.region ?? DEFAULT_S3_REGION;
  const runtime: ArchiveRuntime = {
    doFetch: config.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    timeoutMs: config.timeoutMs ?? DEFAULT_ARCHIVE_TIMEOUT_MS,
    maxTurns: config.maxTurnsPerTranscript ?? DEFAULT_MAX_TURNS,
    gatewayBase: config.gateway?.adminUrl.trim().replace(/\/+$/u, ""),
    gatewayToken: config.gateway?.adminToken?.trim(),
    s3Config: (bucket: string) => ({
      accessKeyId: config.s3.accessKeyId,
      secretAccessKey: config.s3.secretAccessKey,
      endpoint: config.s3.endpoint,
      bucket,
      region,
      forcePathStyle: true,
    }),
  };

  return {
    async readPlanContent(s3Key: string): Promise<string | null> {
      validatePlanS3Key(s3Key);
      const request = createSignedS3Request(
        runtime.s3Config(config.s3.bucket),
        {
          method: "GET",
          key: s3Key,
          signal: AbortSignal.timeout(runtime.timeoutMs),
        },
      );
      const response = await runtime.doFetch(request);
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 plan read failed (${String(response.status)}): ${body}`,
        );
      }
      return response.text();
    },

    async writePlanContent(s3Key: string, content: string): Promise<void> {
      validatePlanS3Key(s3Key);
      const byteLength = Buffer.byteLength(content, "utf8");
      if (byteLength > MAX_PLAN_CONTENT_BYTES) {
        throw new Error(
          `Plan content exceeds ${String(MAX_PLAN_CONTENT_BYTES)} bytes`,
        );
      }
      const request = createSignedS3Request(
        runtime.s3Config(config.s3.bucket),
        {
          method: "PUT",
          key: s3Key,
          body: content,
          contentType: "text/markdown; charset=utf-8",
          signal: AbortSignal.timeout(runtime.timeoutMs),
        },
      );
      const response = await runtime.doFetch(request);
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 plan write failed (${String(response.status)}): ${body}`,
        );
      }
      await response.body?.cancel();
    },

    async getTranscript(
      lookup: TranscriptLookup,
    ): Promise<AgentTranscriptOutput> {
      if (
        runtime.gatewayBase === undefined ||
        runtime.gatewayBase.length === 0
      ) {
        return emptyTranscript();
      }
      return loadArchivedTranscript(runtime, lookup);
    },

    async searchTranscripts(
      query: string,
      limit: number,
      agentKeys?: readonly string[],
    ): Promise<DiscoverHit[]> {
      if (
        runtime.gatewayBase === undefined ||
        runtime.gatewayBase.length === 0
      ) {
        return [];
      }
      const rows = await queryGatewayTraces(
        runtime,
        new URLSearchParams({ limit: "200" }),
      );
      if (rows === null || rows.length === 0) return [];
      return buildTranscriptSearchHits(rows, query, limit, agentKeys ?? []);
    },

    close() {
      // Stateless HTTP archive client.
    },
  };
}
