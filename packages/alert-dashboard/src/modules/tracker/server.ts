import { initTRPC, TRPCError, type TRPC_ERROR_CODE_KEY } from "@trpc/server";
import { z } from "zod";

import type { ServerModule } from "#server/platform/module";
import {
  TrackerActorEnvelopeSchema,
  TrackerBootstrapSchema,
  TrackerBulkUpdateInputSchema,
  TrackerCreateIssueInputSchema,
  TrackerForumAcknowledgeInputSchema,
  TrackerForumInboxInputSchema,
  TrackerForumInboxItemSchema,
  TrackerForumMarkReadInputSchema,
  TrackerIssueByIdentifierInputSchema,
  TrackerIssuePageSchema,
  TrackerIssueSchema,
  TrackerIssuesListInputSchema,
  TrackerUpdateIssueInputSchema,
  TriageQueueInputSchema,
  type TrackerActorEnvelope,
} from "./contract.ts";
import { operatorRefusal } from "#server/platform/error-reports";
import { upstreamFailure } from "./upstream-failure.ts";

export type TrackerOperatorVerification =
  | { readonly login: string; readonly displayName?: string | null }
  | { readonly status: 401 | 403 | 503; readonly error: string };
export type TrackerOperatorVerifier = (
  request: Request,
) => Promise<TrackerOperatorVerification>;
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type TrackerUpstreamConfig = {
  readonly origin: string;
  readonly verifyOperator: TrackerOperatorVerifier;
  readonly fetch?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
};

type TrackerRouterContext = {
  readonly request: Request;
};

const REQUEST_TIMEOUT_MS = 10_000;

const TrpcErrorCodeSchema = z.enum([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "PAYLOAD_TOO_LARGE",
  "TOO_MANY_REQUESTS",
  "TIMEOUT",
  "INTERNAL_SERVER_ERROR",
  "SERVICE_UNAVAILABLE",
]);

const TrpcErrorBodySchema = z.object({
  error: z.object({
    message: z.string().optional(),
    data: z.object({ code: z.string().optional() }).optional(),
  }),
});

const TrpcSuccessBodySchema = z.object({
  result: z.object({ data: z.unknown() }),
});

const IssueListEnvelopeSchema = z.union([
  z.array(TrackerIssueSchema),
  z.object({ items: z.array(TrackerIssueSchema) }).transform((v) => v.items),
]);

const ForumInboxEnvelopeSchema = z.union([
  z.array(TrackerForumInboxItemSchema),
  z
    .object({ items: z.array(TrackerForumInboxItemSchema) })
    .transform((v) => v.items),
]);

function mapStatusToTrpcCode(status: 401 | 403 | 503): TRPC_ERROR_CODE_KEY {
  switch (status) {
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 503:
      return "SERVICE_UNAVAILABLE";
  }
}

function buildAuthoritativeActor(identity: {
  readonly login: string;
  readonly displayName?: string | null;
}): TrackerActorEnvelope {
  const displayName = identity.displayName?.trim();
  return TrackerActorEnvelopeSchema.parse({
    kind: "human",
    key: `human:${identity.login}`,
    name:
      displayName !== undefined && displayName !== ""
        ? displayName
        : identity.login,
    metadata: { harness: "hub" },
  });
}

function statusToFallbackCode(status: number): TRPC_ERROR_CODE_KEY {
  if (status === 409) return "CONFLICT";
  if (status === 404) return "NOT_FOUND";
  if (status === 400) return "BAD_REQUEST";
  return "SERVICE_UNAVAILABLE";
}

function parseUpstreamTrpcError(status: number, rawBody: string): TRPCError {
  try {
    const parsed = TrpcErrorBodySchema.safeParse(JSON.parse(rawBody));
    if (parsed.success) {
      const parsedCode = TrpcErrorCodeSchema.safeParse(
        parsed.data.error.data?.code,
      );
      const code: TRPC_ERROR_CODE_KEY = parsedCode.success
        ? parsedCode.data
        : statusToFallbackCode(status);
      return new TRPCError({
        code,
        message:
          parsed.data.error.message ??
          `Tracker returned HTTP ${String(status)}`,
      });
    }
  } catch {
    // Non-JSON error body falls through to HTTP status mapping.
  }
  const fallbackMessages: Readonly<Record<number, string>> = {
    409: "Record was modified concurrently; reload and retry.",
    404: "Tracker record not found.",
    400: "Invalid Tracker request.",
  };
  return new TRPCError({
    code: statusToFallbackCode(status),
    message: fallbackMessages[status] ?? "Tracker is unavailable.",
  });
}

export type TrackerBackend = {
  readonly query: (
    procedure: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly mutate: (
    procedure: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly ready: () => Promise<boolean>;
};

function createHttpTrackerBackend(
  upstream: TrackerUpstreamConfig,
): TrackerBackend {
  const fetchImpl = upstream.fetch ?? globalThis.fetch;
  const timeoutMs = upstream.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const baseOrigin = upstream.origin.replace(/\/+$/u, "");

  async function callTrpc(
    method: "GET" | "POST",
    procedure: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(`/trpc/${procedure}`, `${baseOrigin}/`);
    if (method === "GET" && input !== undefined) {
      url.searchParams.set("input", JSON.stringify(input));
    }
    let response: Response;
    let text: string;
    const deadline = AbortSignal.timeout(timeoutMs);
    try {
      response = await fetchImpl(url, {
        method,
        redirect: "manual",
        headers: {
          accept: "application/json",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(input) } : {}),
        signal: AbortSignal.any([signal, deadline]),
      });
      text = await response.text();
    } catch (error) {
      throw upstreamFailure(procedure, deadline.aborted, error);
    }
    if (!response.ok) {
      throw parseUpstreamTrpcError(response.status, text);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "Tracker returned invalid JSON.",
      });
    }
    const envelope = TrpcSuccessBodySchema.safeParse(json);
    if (!envelope.success) {
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "Tracker returned an unexpected response envelope.",
      });
    }
    return envelope.data.result.data;
  }

  return {
    query: (procedure, input, signal) =>
      callTrpc("GET", procedure, input, signal),
    mutate: (procedure, input, signal) =>
      callTrpc("POST", procedure, input, signal),
    ready: async () => {
      try {
        const response = await fetchImpl(new URL("/readyz", `${baseOrigin}/`), {
          redirect: "manual",
          signal: AbortSignal.timeout(5000),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}

const t = initTRPC.context<TrackerRouterContext>().create();

export function createTrackerBffRouter(
  backend: TrackerBackend | null,
  verifyOperator: TrackerOperatorVerifier | null,
) {
  const requireConfigured = t.middleware(({ next }) => {
    if (backend === null || verifyOperator === null) {
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "Tracker live BFF is not configured.",
      });
    }
    return next({ ctx: { backend, verifyOperator } });
  });

  const operatorProcedure = t.procedure
    .use(requireConfigured)
    .use(async ({ ctx, next }) => {
      const verified = await ctx.verifyOperator(ctx.request);
      if ("error" in verified) {
        throw new TRPCError({
          code: mapStatusToTrpcCode(verified.status),
          message: verified.error,
          cause: operatorRefusal(verified),
        });
      }
      return next({
        ctx: {
          ...ctx,
          actor: buildAuthoritativeActor(verified),
        },
      });
    });

  return t.router({
    meta: t.router({
      bootstrap: operatorProcedure.query(async ({ ctx }) => {
        const raw = await ctx.backend.query(
          "meta.bootstrap",
          undefined,
          ctx.request.signal,
        );
        return TrackerBootstrapSchema.parse(raw);
      }),
    }),
    issues: t.router({
      triageQueue: operatorProcedure
        .input(TriageQueueInputSchema)
        .query(async ({ ctx, input }) => {
          return Promise.all(
            input.teamKeys.map(async (teamKey) => {
              const raw = await ctx.backend.query(
                "issues.list",
                {
                  teamKey,
                  states: ["Triage"],
                  includeArchived: false,
                  limit: input.limit,
                },
                ctx.request.signal,
              );
              return { teamKey, ...TrackerIssuePageSchema.parse(raw) };
            }),
          );
        }),
      list: operatorProcedure
        .input(TrackerIssuesListInputSchema)
        .query(async ({ ctx, input }) => {
          const raw = await ctx.backend.query(
            "issues.list",
            input,
            ctx.request.signal,
          );
          return IssueListEnvelopeSchema.parse(raw);
        }),
      byIdentifier: operatorProcedure
        .input(TrackerIssueByIdentifierInputSchema)
        .query(async ({ ctx, input }) => {
          const raw = await ctx.backend.query(
            "issues.byIdentifier",
            {
              identifier: input.identifier,
              viewerActorKey: ctx.actor.key,
            },
            ctx.request.signal,
          );
          return TrackerIssueSchema.parse(raw);
        }),
      create: operatorProcedure
        .input(TrackerCreateIssueInputSchema)
        .mutation(async ({ ctx, input }) => {
          const raw = await ctx.backend.mutate(
            "issues.create",
            {
              ...input,
              actor: ctx.actor,
            },
            ctx.request.signal,
          );
          return TrackerIssueSchema.parse(raw);
        }),
      update: operatorProcedure
        .input(TrackerUpdateIssueInputSchema)
        .mutation(async ({ ctx, input }) => {
          const raw = await ctx.backend.mutate(
            "issues.update",
            {
              ...input,
              actor: ctx.actor,
            },
            ctx.request.signal,
          );
          return TrackerIssueSchema.parse(raw);
        }),
      bulkUpdate: operatorProcedure
        .input(TrackerBulkUpdateInputSchema)
        .mutation(async ({ ctx, input }) => {
          return ctx.backend.mutate(
            "issues.bulkUpdate",
            {
              ...input,
              actor: ctx.actor,
            },
            ctx.request.signal,
          );
        }),
    }),
    forum: t.router({
      inbox: operatorProcedure
        .input(TrackerForumInboxInputSchema)
        .query(async ({ ctx, input }) => {
          const raw = await ctx.backend.query(
            "forum.inbox",
            {
              viewerActorKey: ctx.actor.key,
              unreadOnly: input.unreadOnly,
              limit: input.limit,
            },
            ctx.request.signal,
          );
          return ForumInboxEnvelopeSchema.parse(raw);
        }),
      markRead: operatorProcedure
        .input(TrackerForumMarkReadInputSchema)
        .mutation(async ({ ctx, input }) => {
          return ctx.backend.mutate(
            "forum.markRead",
            {
              ...input,
              actor: ctx.actor,
            },
            ctx.request.signal,
          );
        }),
      acknowledge: operatorProcedure
        .input(TrackerForumAcknowledgeInputSchema)
        .mutation(async ({ ctx, input }) => {
          await ctx.backend.mutate(
            "forum.markRead",
            {
              id: input.id,
              actor: ctx.actor,
            },
            ctx.request.signal,
          );
          if (
            input.expectedRevision !== undefined &&
            input.note !== undefined
          ) {
            return ctx.backend.mutate(
              "forum.resolve",
              {
                id: input.id,
                expectedRevision: input.expectedRevision,
                note: input.note,
                actor: ctx.actor,
              },
              ctx.request.signal,
            );
          }
          return { acknowledged: true, id: input.id };
        }),
    }),
  });
}

export type HubTrackerRouter = ReturnType<typeof createTrackerBffRouter>;

/**
 * Hub's server-authoritative Tracker Triage BFF mounted at `/api/tracker/trpc`
 * and `/readyz/tracker`. Verifies the Tailscale operator identity and attaches
 * a server-constructed `ActorEnvelope` to every forwarded mutation.
 */
export function createTrackerServerModule(
  upstream?: TrackerUpstreamConfig,
): ServerModule {
  const backend =
    upstream === undefined ? null : createHttpTrackerBackend(upstream);
  const router = createTrackerBffRouter(
    backend,
    upstream?.verifyOperator ?? null,
  );
  return {
    id: "tracker",
    register() {
      // All operations are exposed through `/api/tracker/trpc`.
    },
    trpc: {
      router,
      createContext: (request) => ({ request }),
    },
    async ready() {
      return backend === null ? false : backend.ready();
    },
  };
}
