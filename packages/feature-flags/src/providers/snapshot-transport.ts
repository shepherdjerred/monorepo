import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";
import type {
  FlagsTransport,
  ParsedFlagsDeployment,
} from "@shepherdjerred/feature-flags/config/schema.ts";
import type { FlagsEvaluationRouter } from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import {
  SnapshotContractError,
  SnapshotUnavailableError,
} from "@shepherdjerred/feature-flags/providers/snapshot-refresh.ts";

/**
 * How `FlagsProvider` reads its deployment's snapshot: REST
 * (`GET /v1/deployments/:catalog/:stage/snapshot` with `ETag`) or tRPC
 * (`evaluation.snapshot` with the held revision). `FLAGS_TRANSPORT` picks one
 * at start-up; a failure on one is never retried on the other.
 *
 * An availability failure (no answer, a non-200 answer) throws
 * `SnapshotUnavailableError`. A 200 whose body cannot be read is a broken
 * contract and throws as itself.
 */
export type FlagsSnapshotTransport = {
  readonly name: FlagsTransport;
  readonly fetch: (request: SnapshotRequest) => Promise<FetchedSnapshot>;
};

export type SnapshotRequest = {
  /** The snapshot the provider holds, for a conditional read. */
  readonly held:
    | { readonly revision: number; readonly validator: string | undefined }
    | undefined;
  readonly signal: AbortSignal;
};

export type FetchedSnapshot =
  | { readonly kind: "not-modified" }
  | {
      readonly kind: "snapshot";
      readonly raw: unknown;
      /** REST's `ETag`, kept for the next conditional read. */
      readonly validator: string | undefined;
    };

export type FlagsHttpResponse = {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
};

export type FlagsFetcher = (
  url: string,
  init: {
    readonly method: "GET";
    readonly headers: Readonly<Record<string, string>>;
    readonly signal: AbortSignal;
  },
) => Promise<FlagsHttpResponse>;

/** Any fetch-shaped function; tests route it to the Flags server's app. */
export type FlagsTrpcFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function baseOf(url: string): string {
  return url.replace(/\/+$/u, "");
}

export function createRestSnapshotTransport(input: {
  readonly url: string;
  readonly deployment: ParsedFlagsDeployment;
  readonly fetcher?: FlagsFetcher;
}): FlagsSnapshotTransport {
  const snapshotUrl = `${baseOf(input.url)}/v1/deployments/${encodeURIComponent(input.deployment.catalog)}/${encodeURIComponent(input.deployment.stage)}/snapshot`;
  const fetcher: FlagsFetcher =
    input.fetcher ?? ((url, init) => fetch(url, init));
  return {
    name: "rest",
    async fetch({ held, signal }) {
      const sentEtag = held?.validator;
      const response = await fetcher(snapshotUrl, {
        method: "GET",
        headers: {
          Accept: "application/json",
          ...(sentEtag === undefined ? {} : { "If-None-Match": sentEtag }),
        },
        signal,
      });
      if (response.status === 304) {
        if (sentEtag === undefined) {
          throw new SnapshotContractError(
            "Unconditional flags snapshot request returned 304",
          );
        }
        const etag = response.headers.get("etag");
        if (etag !== null && etag !== sentEtag) {
          throw new SnapshotUnavailableError(
            "Flags snapshot returned a mismatched conditional validator",
          );
        }
        return { kind: "not-modified" };
      }
      if (response.status !== 200) {
        throw new SnapshotUnavailableError(
          `flags snapshot request failed: ${String(response.status)} ${response.statusText}`,
        );
      }
      const raw = await response.json();
      const etag = response.headers.get("etag");
      return {
        kind: "snapshot",
        raw,
        validator: etag !== null && etag.length > 0 ? etag : undefined,
      };
    },
  };
}

const TrpcSnapshotReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("not-modified"),
    revision: z.number().int().nonnegative(),
  }),
  // The document itself is checked by the provider, as REST's body is.
  z.looseObject({ kind: z.literal("snapshot") }),
]);

/** Why a tRPC snapshot call failed, given the status its response had. */
function trpcFailure(error: Error, status: number | undefined): Error {
  if (status === undefined) {
    return new SnapshotUnavailableError(
      "Flags snapshot transport unavailable",
      { cause: error },
    );
  }
  if (status !== 200) {
    return new SnapshotUnavailableError(
      `flags snapshot request failed: ${String(status)} ${error.message}`,
      { cause: error },
    );
  }
  // A 200 tRPC could not read is a broken contract, as REST's bad JSON is.
  if (error.cause instanceof SyntaxError) return error.cause;
  return new SnapshotContractError(
    `Flags snapshot reply was unreadable: ${error.message}`,
    { cause: error },
  );
}

function interpretTrpcReply(
  reply: unknown,
  held: SnapshotRequest["held"],
): FetchedSnapshot {
  const result = TrpcSnapshotReplySchema.safeParse(reply);
  if (!result.success) {
    throw new SnapshotContractError(
      `Flags snapshot reply is malformed: ${result.error.message}`,
    );
  }
  const parsed = result.data;
  if (parsed.kind === "not-modified") {
    if (held === undefined) {
      throw new SnapshotContractError(
        "Unconditional flags snapshot request returned not-modified",
      );
    }
    if (parsed.revision !== held.revision) {
      throw new SnapshotUnavailableError(
        "Flags snapshot returned a mismatched conditional validator",
      );
    }
    return { kind: "not-modified" };
  }
  const { kind: _kind, ...document } = parsed;
  return { kind: "snapshot", raw: document, validator: undefined };
}

export function createTrpcSnapshotTransport(input: {
  readonly url: string;
  readonly deployment: ParsedFlagsDeployment;
  readonly fetch?: FlagsTrpcFetch;
}): FlagsSnapshotTransport {
  const endpoint = `${baseOf(input.url)}/trpc`;
  const send: FlagsTrpcFetch =
    input.fetch ?? (async (url, init) => fetch(url, init));
  return {
    name: "trpc",
    async fetch({ held, signal }) {
      // The status tRPC's link saw, so a non-200 is availability whatever
      // its body, as on REST.
      let status: number | undefined;
      const client = createTRPCClient({
        router: routerType<FlagsEvaluationRouter>(),
        links: [
          httpLink({
            url: endpoint,
            // tRPC's `ResponseEsque` is narrower than Bun's `Response`; hand
            // it only what `httpLink` reads.
            fetch: async (url: string | URL | Request, init) => {
              const response = await send(url, {
                ...init,
                signal: init?.signal ?? null,
              });
              status = response.status;
              return {
                status: response.status,
                ok: response.ok,
                headers: response.headers,
                json: async (): Promise<unknown> => response.json(),
                text: async () => response.text(),
                body: null,
              };
            },
          }),
        ],
      });
      let reply: unknown;
      try {
        reply = await client.evaluation.snapshot.query(
          {
            deployment: input.deployment.id,
            ...(held === undefined ? {} : { knownRevision: held.revision }),
          },
          { signal },
        );
      } catch (error) {
        if (!(error instanceof TRPCClientError)) throw error;
        throw trpcFailure(error, status);
      }
      return interpretTrpcReply(reply, held);
    },
  };
}
