import {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TRPC_PATH,
  executeTrpcCall,
} from "@shepherdjerred/agent-identity/client";
import { DispatchProviderSchema } from "@shepherdjerred/agent-identity/dispatch-contract";
import { z } from "zod";

const RecommendProviderInputSchema = z.object({
  candidates: z.array(DispatchProviderSchema).min(1),
});

const RecommendProviderResponseSchema = z.object({
  provider: DispatchProviderSchema.nullable(),
  reason: z.string(),
  remainingPct: z.number().min(0).max(100).nullable(),
});

export type RecommendProviderResponse = z.infer<
  typeof RecommendProviderResponseSchema
>;

export type RecommendProviderClient = {
  recommendProvider: (input: {
    candidates: readonly z.infer<typeof DispatchProviderSchema>[];
  }) => Promise<RecommendProviderResponse>;
};

export type RecommendProviderEndpoint = {
  readonly baseUrl: string;
  readonly token?: string | undefined;
};

/** Usage lookup for incident auto-dispatch, without the full dispatch client. */
export function createRecommendProviderClient(
  endpoint: RecommendProviderEndpoint,
): RecommendProviderClient {
  const { baseUrl, token } = endpoint;
  const endpointPrefix = `${baseUrl.replace(/\/+$/u, "")}${DEFAULT_TRPC_PATH}`;
  return {
    recommendProvider: (input) =>
      executeTrpcCall({
        doFetch: (request, init) => globalThis.fetch(request, init),
        baseProcedureUrl: `${endpointPrefix}/dispatch.recommendProvider`,
        method: "GET",
        procedure: "dispatch.recommendProvider",
        token,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        signal: undefined,
        identity: undefined,
        inputSchema: RecommendProviderInputSchema,
        outputSchema: RecommendProviderResponseSchema,
        rawInput: input,
      }),
  };
}
