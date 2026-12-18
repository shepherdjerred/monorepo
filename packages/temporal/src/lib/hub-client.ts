import type { AppRouter } from "@shepherdjerred/alert-dashboard/trpc-contract";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import { z } from "zod";

export type HubTrpcFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type CreateHubTrpcClientOptions = {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: HubTrpcFetch | undefined;
};

const DEFAULT_TIMEOUT_MS = 20_000;

const TrpcErrorStatusDataSchema = z.object({
  httpStatus: z.number().int().optional(),
});
const TrpcErrorMetaSchema = z.object({
  response: z.object({ status: z.number().int() }).optional(),
});

/** Extracts an HTTP status from a `TRPCClientError`, if the server sent one. */
export function extractTrpcHttpStatus(error: unknown): number | undefined {
  if (!(error instanceof TRPCClientError)) return undefined;
  const data: unknown = error.data;
  const fromData = TrpcErrorStatusDataSchema.safeParse(data).data?.httpStatus;
  if (fromData !== undefined) return fromData;
  return TrpcErrorMetaSchema.safeParse(error.meta).data?.response?.status;
}

/**
 * Typed tRPC client for Hub (`alert-dashboard`) machine calls authenticated
 * with `OPS_INGEST_TOKEN`.
 */
export function createHubTrpcClient(options: CreateHubTrpcClientOptions) {
  const base = options.baseUrl.replace(/\/+$/u, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const send: HubTrpcFetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));

  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${base}/trpc`,
        headers: {
          authorization: `Bearer ${options.token}`,
        },
        fetch: async (target: string | URL | Request, init) => {
          const timeoutSignal = AbortSignal.timeout(timeoutMs);
          const signal =
            options.signal === undefined
              ? timeoutSignal
              : AbortSignal.any([options.signal, timeoutSignal]);
          const response = await send(target, {
            ...init,
            signal,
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
}
