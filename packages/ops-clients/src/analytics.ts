import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import type { AppRouter } from "@shepherdjerred/analytics/trpc-contract";
import {
  AnalyticsFacetSchema,
  type AnalyticsFacet,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  createTrpcFetch,
  serviceBaseUrl,
  UpstreamError,
  type Fetch,
} from "./http.ts";

export type OpsFacetRequest = {
  siteKeys?: string[];
};

/**
 * Credentialless, read-only tRPC client for the first-party
 * `@shepherdjerred/analytics` service (`/trpc`).
 */
export class AnalyticsClient {
  readonly #url: string;
  readonly #client;

  constructor(options: { baseUrl: string; fetch?: Fetch; timeoutMs?: number }) {
    this.#url = serviceBaseUrl("Analytics", options.baseUrl);
    this.#client = createTRPCClient({
      router: routerType<AppRouter>(),
      links: [
        httpLink({
          url: `${this.#url}/trpc`,
          fetch: createTrpcFetch(
            "analytics",
            options.fetch,
            options.timeoutMs ?? 20_000,
          ),
        }),
      ],
    });
  }

  /** Fetch the full product analytics ops facet in a single in-cluster call. */
  async opsFacet(input?: OpsFacetRequest): Promise<AnalyticsFacet> {
    let raw: unknown;
    try {
      raw = await this.#client.opsFacet.query(input);
    } catch (error: unknown) {
      if (error instanceof Error && error.cause instanceof UpstreamError) {
        throw error.cause;
      }
      throw error;
    }
    const parsed = AnalyticsFacetSchema.safeParse(raw);
    if (!parsed.success) {
      throw new UpstreamError(
        "analytics",
        "response did not match opsFacet schema",
      );
    }
    return parsed.data;
  }
}
