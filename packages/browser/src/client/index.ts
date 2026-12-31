import {
  createTRPCClient,
  routerType,
  type TRPCClient,
  httpBatchLink,
} from "@trpc/client";
import type { AppRouter } from "#contract/trpc-contract.ts";

export type BrowserClientTarget =
  | {
      readonly kind: "unix";
      readonly socketPath: string;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly kind: "http";
      readonly baseUrl: string;
      readonly token?: string | undefined;
      readonly timeoutMs?: number | undefined;
    };

export type BrowserTrpcClient = ReturnType<typeof createBrowserClient>;

type TrpcFetchFn = NonNullable<Parameters<typeof httpBatchLink>[0]["fetch"]>;

function buildTrpcFetch(options: {
  readonly unixSocketPath?: string | undefined;
  readonly timeoutMs: number;
}): TrpcFetchFn {
  return async (target, init) => {
    const endpoint = target instanceof Request ? target.url : String(target);
    const fetchOpts: RequestInit & { unix?: string } = {
      signal: AbortSignal.timeout(options.timeoutMs),
    };
    if (options.unixSocketPath !== undefined) {
      fetchOpts.unix = options.unixSocketPath;
    }
    if (init !== undefined) {
      if (init.method !== undefined) fetchOpts.method = init.method;
      if (init.headers !== undefined) {
        fetchOpts.headers = new Headers(init.headers);
      }
      if (typeof init.body === "string") fetchOpts.body = init.body;
    }
    const res = await fetch(endpoint, fetchOpts);
    return {
      headers: res.headers,
      status: res.status,
      ok: res.ok,
      body: null,
      json: (): Promise<unknown> => res.json(),
      text: () => res.text(),
    };
  };
}

/**
 * Lightweight typed tRPC client safe to bundle into compiled `toolkit`, Hub,
 * Streambot, Temporal, and Media without dragging in Patchright or server code.
 */
export function createBrowserClient(
  target: BrowserClientTarget,
): TRPCClient<AppRouter> {
  const timeoutMs = target.timeoutMs ?? 60_000;
  if (target.kind === "unix") {
    return createTRPCClient({
      router: routerType<AppRouter>(),
      links: [
        httpBatchLink({
          url: "http://daemon/trpc",
          fetch: buildTrpcFetch({
            unixSocketPath: target.socketPath,
            timeoutMs,
          }),
        }),
      ],
    });
  }

  const normalizedBase = target.baseUrl.replace(/\/$/u, "");
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: `${normalizedBase}/trpc`,
        headers: () =>
          target.token === undefined || target.token.length === 0
            ? {}
            : { authorization: `Bearer ${target.token}` },
        fetch: buildTrpcFetch({ timeoutMs }),
      }),
    ],
  });
}
