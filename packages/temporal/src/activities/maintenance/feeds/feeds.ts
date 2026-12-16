import { createTRPCClient, httpLink } from "@trpc/client";
import type { AppRouter } from "@shepherdjerred/feeds/trpc-contract";
import { z } from "zod";

const NonNegativeCountSchema = z.number().int().nonnegative();

export const FeedsRefreshSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  polled: NonNegativeCountSchema,
  notModified: NonNegativeCountSchema,
  updated: NonNegativeCountSchema,
  failed: NonNegativeCountSchema,
  backedOff: NonNegativeCountSchema,
  newEntries: NonNegativeCountSchema,
  autoReadEntries: NonNegativeCountSchema,
});

export type FeedsRefreshSummary = z.infer<typeof FeedsRefreshSummarySchema>;

export type FeedsMaintenanceActivities = {
  triggerFeedsRefresh: () => Promise<FeedsRefreshSummary>;
};

export type FeedsHttpFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type TriggerFeedsRefreshDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: FeedsHttpFetcher | undefined;
};

const REFRESH_TIMEOUT_MS = 180_000;

export async function triggerFeedsRefreshWithDeps(
  deps: TriggerFeedsRefreshDeps = {},
): Promise<FeedsRefreshSummary> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: FeedsHttpFetcher = deps.fetchImpl ?? fetch;
  const baseUrl = env["FEEDS_URL"]?.trim().replace(/\/+$/u, "");
  const machineToken = env["FEEDS_MACHINE_TOKEN"]?.trim();
  if (baseUrl === undefined || baseUrl.length === 0) {
    throw new Error("FEEDS_URL is required for triggerFeedsRefresh");
  }
  if (machineToken === undefined || machineToken.length === 0) {
    throw new Error("FEEDS_MACHINE_TOKEN is required for triggerFeedsRefresh");
  }

  const client = createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${baseUrl}/trpc`,
        headers: {
          authorization: `Bearer ${machineToken}`,
        },
        fetch: async (target: string | URL | Request, init) => {
          const response = await fetchImpl(target, {
            ...init,
            signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
          });
          return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            json: (): Promise<unknown> => response.json(),
            text: () => response.text(),
            body: null,
          };
        },
      }),
    ],
  });

  const summary = await client.internal.refresh.mutate();
  return FeedsRefreshSummarySchema.parse(summary);
}

export const feedsActivities: FeedsMaintenanceActivities = {
  triggerFeedsRefresh: () => triggerFeedsRefreshWithDeps(),
};
