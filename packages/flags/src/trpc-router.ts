import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { flagDeployments } from "@shepherdjerred/feature-flags/deployments.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { diffProjectedDeploymentFlags } from "@shepherdjerred/feature-flags/flags-drift.ts";
import {
  flagsSnapshotProcedure,
  type FlagsEvaluationContext,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import type { FlagValueKeyIssue } from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import {
  FlagsArchiveResponseSchema,
  FlagsExceptionsResponseSchema,
  FlagsHistoryResponseSchema,
  FlagsMetadataResponseSchema,
  FlagsUsageResponseSchema,
} from "@shepherdjerred/feature-flags/flags-wire.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { actorOf } from "./audit-routes.ts";
import {
  archiveView,
  exceptionsView,
  historyView,
  metadataView,
} from "./audit-views.ts";
import { principalOf } from "./auth.ts";
import { flagsChangeStream, type FlagsChangeBus } from "./live/change-bus.ts";
import {
  FlagsMentionsResponseSchema,
  queryFlagMentions,
  type FlagsMentionsOptions,
} from "./mentions/index.ts";
import {
  ApplyBodySchema,
  CreateMissingBodySchema,
  RetireBodySchema,
} from "./schema.ts";
import type { FlagsRepository } from "./repository.ts";
import {
  HISTORY_PAGE_LIMIT,
  type ApplyFailure,
  type DeploymentDocument,
} from "./store-shared.ts";
import { usageView, type FlagsUsageTracker } from "./usage.ts";

export type FlagsTRPCContext = ConsoleTRPCContext &
  FlagsEvaluationContext & {
    readonly store: FlagsRepository;
    readonly usage: FlagsUsageTracker;
    readonly changes: FlagsChangeBus;
    readonly mentions: FlagsMentionsOptions;
    /** `X-Flags-Actor`: a machine caller's advisory audit label. */
    readonly actorLabel: string | undefined;
    /** Names the request in the unlabelled-machine-write warning. */
    readonly requestPath: string;
  };

/** A write the store refused for a reason the caller can act on. */
type FlagsWriteRefusal =
  | {
      readonly kind: "conflict";
      readonly revision: number;
      readonly flags: readonly FlagValue[];
    }
  | {
      readonly kind: "invalid";
      readonly issues: readonly FlagValueKeyIssue[];
    };

/** `catalog/stage`, the id every management call names a deployment by. */
const DeploymentIdSchema = z
  .string()
  .regex(/^[^/]+\/[^/]+$/u, "deployment must be catalog/stage");

const DeploymentInputSchema = z.strictObject({
  deployment: DeploymentIdSchema,
});

const { router, t } = createConsoleTRPC<FlagsTRPCContext>();

/**
 * Every procedure is management: the identity scheme already refused any
 * request it could not name, so this only narrows `ctx` to the principal.
 */
const operatorProcedure = t.procedure.use(async ({ ctx, next }) => {
  const principal = principalOf(ctx.identity);
  if (principal === undefined) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "authenticated private ingress required",
    });
  }
  return next({
    ctx: {
      actor: () =>
        actorOf(principal, ctx.actorLabel, {
          method: "POST",
          path: ctx.requestPath,
        }),
    },
  });
});

function unknownDeployment(): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message: "unknown deployment" });
}

async function documentOf(
  store: FlagsRepository,
  id: string,
): Promise<DeploymentDocument> {
  const document = await store.document(id);
  if (document === undefined) throw unknownDeployment();
  return document;
}

/** Turns a refusal into what the caller sees: an outcome or a tRPC error. */
function refusal(failure: ApplyFailure): FlagsWriteRefusal {
  switch (failure.kind) {
    case "conflict": {
      return {
        kind: "conflict",
        revision: failure.document.revision,
        flags: failure.document.flags,
      };
    }
    case "invalid-values": {
      return { kind: "invalid", issues: failure.issues };
    }
    case "duplicate-key": {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `duplicate flag key: ${failure.key}`,
      });
    }
    case "unknown-deployment": {
      throw unknownDeployment();
    }
  }
}

/** Every deployment compared with its inventory projection. */
export async function diffView(store: FlagsRepository) {
  return {
    deployments: await Promise.all(
      flagDeployments.map(async (deployment) => {
        const document = await store.document(deployment.id);
        if (document === undefined) {
          throw new Error(`seeded deployment ${deployment.id} is missing`);
        }
        return diffProjectedDeploymentFlags(deployment, document);
      }),
    ),
  };
}

/**
 * The management API, beside the `/v1` REST routes it mirrors (see
 * `README.md`), plus the credentialless `evaluation.snapshot` for the Temporal
 * repo worker, whose `FLAGS_URL` is this listener. Evaluation itself is served
 * on the evaluation listener (`flagsEvaluationRouter`).
 */
export const flagsRouter = router({
  evaluation: router({ snapshot: flagsSnapshotProcedure }),
  deployments: router({
    /** Every stored deployment's id, revision and flag count. */
    list: operatorProcedure.query(({ ctx }) => ctx.store.list()),
    /** One deployment's document. */
    get: operatorProcedure
      .input(DeploymentInputSchema)
      .query(({ ctx, input }) => documentOf(ctx.store, input.deployment)),
    /** Inventory facts, added time and last change for each live key. */
    metadata: operatorProcedure
      .input(DeploymentInputSchema)
      .output(FlagsMetadataResponseSchema)
      .query(async ({ ctx, input }) =>
        metadataView(ctx.store, await documentOf(ctx.store, input.deployment)),
      ),
    /** Writes flags at `expectedRevision`; nothing is written on a refusal. */
    applyFlags: operatorProcedure
      .input(ApplyBodySchema.extend({ deployment: DeploymentIdSchema }))
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.store.apply(
          input.deployment,
          input.expectedRevision,
          input.flags,
          ctx.actor(),
        );
        if (result.ok) {
          ctx.changes.publish({
            deployment: input.deployment,
            revision: result.revision,
            kind: "apply",
            keys: input.flags.map((flag) => flag.key),
          });
          return { kind: "saved" as const, revision: result.revision };
        }
        return refusal(result.failure);
      }),
    /** Inserts absent keys; an existing body is left as it is. */
    createMissing: operatorProcedure
      .input(CreateMissingBodySchema.extend({ deployment: DeploymentIdSchema }))
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.store.createMissing(
          input.deployment,
          input.flags,
          ctx.actor(),
        );
        if (result.ok) {
          if (result.created.length > 0) {
            ctx.changes.publish({
              deployment: input.deployment,
              revision: result.revision,
              kind: "create-missing",
              keys: result.created,
            });
          }
          return {
            kind: "saved" as const,
            revision: result.revision,
            created: result.created,
          };
        }
        return refusal(result.failure);
      }),
    /** Deletes keys at `expectedRevision`; every key must be live. */
    retire: operatorProcedure
      .input(RetireBodySchema.extend({ deployment: DeploymentIdSchema }))
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.store.retire(
          input.deployment,
          input.expectedRevision,
          input.keys,
          ctx.actor(),
        );
        if (result.ok) {
          ctx.changes.publish({
            deployment: input.deployment,
            revision: result.revision,
            kind: "retire",
            keys: input.keys,
          });
          return { kind: "saved" as const, revision: result.revision };
        }
        return result.failure.kind === "missing"
          ? { kind: "missing" as const, keys: result.failure.keys }
          : refusal(result.failure);
      }),
  }),
  flags: router({
    /** One live flag and its document's revision. */
    get: operatorProcedure
      .input(DeploymentInputSchema.extend({ key: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const found = await ctx.store.flag(input.deployment, input.key);
        if (found !== undefined) return found;
        if ((await ctx.store.revision(input.deployment)) === undefined) {
          throw unknownDeployment();
        }
        throw new TRPCError({ code: "NOT_FOUND", message: "FLAG_NOT_FOUND" });
      }),
    /**
     * A key's audit history, newest first. `cursor` is the `nextBefore` of
     * the previous page; a retired key's history is still served.
     */
    history: operatorProcedure
      .input(
        DeploymentInputSchema.extend({
          key: z.string().min(1),
          limit: z.number().int().min(1).max(HISTORY_PAGE_LIMIT).default(50),
          cursor: z.number().int().positive().nullish(),
          // Sent by TanStack Query's infinite queries; pages only go older.
          direction: z.enum(["forward", "backward"]).optional(),
        }),
      )
      .output(FlagsHistoryResponseSchema)
      .query(async ({ ctx, input }) => {
        await documentOf(ctx.store, input.deployment);
        return historyView(ctx.store, input.deployment, input.key, {
          before: input.cursor ?? undefined,
          limit: input.limit,
        });
      }),
    /** Read-time Tracker & Incidents backlinks for entity refs linked to a flag. */
    mentions: operatorProcedure
      .input(
        DeploymentInputSchema.extend({
          key: z.string().min(1),
          limit: z.number().int().min(1).max(200).default(50),
        }),
      )
      .output(FlagsMentionsResponseSchema)
      .query(async ({ ctx, input }) => {
        await documentOf(ctx.store, input.deployment);
        return queryFlagMentions(
          input.deployment,
          input.key,
          input.limit,
          ctx.mentions,
        );
      }),
  }),
  /** Every deployment compared with the repository inventory. */
  diff: operatorProcedure.query(({ ctx }) => diffView(ctx.store)),
  /** Where each key is read, and when consumers last fetched or evaluated. */
  usage: operatorProcedure
    .output(FlagsUsageResponseSchema)
    .query(({ ctx }) => usageView(ctx.usage, ctx.store)),
  /** Retired keys per deployment. */
  archive: operatorProcedure
    .output(FlagsArchiveResponseSchema)
    .query(({ ctx }) => archiveView(ctx.store)),
  /** Declared default-off / targeted exceptions across every active deployment. */
  exceptions: operatorProcedure
    .output(FlagsExceptionsResponseSchema)
    .query(({ ctx }) => exceptionsView(ctx.store)),
  events: router({
    /** Live stream of committed flag changes over SSE (`httpSubscriptionLink`). */
    changes: operatorProcedure.subscription(({ ctx, signal }) =>
      flagsChangeStream(ctx.changes, signal),
    ),
  }),
});

export type FlagsRouter = typeof flagsRouter;
