import { initTRPC, TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { z } from "zod";
import type { FlagEvaluation, FlagValue } from "./evaluate.ts";

/**
 * The Flags evaluation API as tRPC: the deployment snapshot every consumer
 * polls and boolean evaluation. The Flags server mounts it beside the REST
 * snapshot and evaluate routes on the evaluation listener (`7361`), and the
 * snapshot procedure on the management listener's `/trpc` (`7360`) for the
 * Temporal repo worker. The `FlagsProvider` tRPC transport calls it with the
 * router type, so the contract lives here, below both of them.
 *
 * Both procedures are credentialless: a request carrying `Authorization` is
 * refused, as on REST.
 */

type FlagsEvaluationProcedure = "snapshot" | "evaluate";

/** A snapshot read, answered from the store by the same handler REST uses. */
export type FlagsSnapshotRead =
  | { readonly kind: "unknown-deployment" }
  /** `knownRevision` is still current; REST's 304. */
  | { readonly kind: "not-modified"; readonly revision: number }
  | {
      readonly kind: "snapshot";
      readonly deployment: string;
      readonly revision: number;
      readonly flags: readonly FlagValue[];
    };

export type FlagsEvaluateRead =
  | FlagEvaluation<boolean>
  | { readonly kind: "unknown-deployment" };

/** What the Flags server puts in the tRPC context for these procedures. */
export type FlagsEvaluationContext = {
  readonly evaluation: {
    /** Whether the request carried an `Authorization` header. */
    readonly credentialed: boolean;
    readonly snapshot: (
      deployment: string,
      knownRevision: number | undefined,
    ) => FlagsSnapshotRead | Promise<FlagsSnapshotRead>;
    readonly evaluate: (
      input: FlagsEvaluateInput,
    ) => FlagsEvaluateRead | Promise<FlagsEvaluateRead>;
    /** Counts one call by procedure and the HTTP status it answers with. */
    readonly observe?: (
      procedure: FlagsEvaluationProcedure,
      status: number,
    ) => void;
  };
};

/** `catalog/stage`, as the REST snapshot path names it. */
const DeploymentIdSchema = z
  .string()
  .regex(/^[^/]+\/[^/]+$/u, "deployment must be catalog/stage");

const FlagsSnapshotInputSchema = z.strictObject({
  deployment: DeploymentIdSchema,
  /** The revision the caller holds; REST's `If-None-Match`. */
  knownRevision: z.number().int().nonnegative().optional(),
});

/** The REST `POST /v1/evaluate` body, shared by both surfaces. */
export const FlagsEvaluateInputSchema = z.strictObject({
  deployment: z.string().min(1),
  key: z.string().min(1),
  context: z.record(z.string(), z.string()).optional(),
});

export type FlagsEvaluateInput = z.infer<typeof FlagsEvaluateInputSchema>;

export const CREDENTIALLESS_MESSAGE = "evaluation does not accept credentials";

const t = initTRPC.context<FlagsEvaluationContext>().create();

/** Counts the call, refuses credentials, then runs the procedure. */
function credentiallessProcedure(procedure: FlagsEvaluationProcedure) {
  return t.procedure
    .use(async ({ ctx, next }) => {
      const result = await next();
      ctx.evaluation.observe?.(
        procedure,
        result.ok ? 200 : getHTTPStatusCodeFromError(result.error),
      );
      return result;
    })
    .use(async ({ ctx, next }) => {
      if (ctx.evaluation.credentialed) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: CREDENTIALLESS_MESSAGE,
        });
      }
      return next();
    });
}

function unknownDeployment(): TRPCError {
  return new TRPCError({ code: "NOT_FOUND", message: "unknown deployment" });
}

/**
 * A deployment's flags, or `{ kind: "not-modified" }` when `knownRevision` is
 * current. An unknown deployment is `NOT_FOUND`.
 */
export const flagsSnapshotProcedure = credentiallessProcedure("snapshot")
  .input(FlagsSnapshotInputSchema)
  .query(async ({ ctx, input }) => {
    const read = await ctx.evaluation.snapshot(
      input.deployment,
      input.knownRevision,
    );
    if (read.kind === "unknown-deployment") throw unknownDeployment();
    return read;
  });

/**
 * One boolean flag for a context. A missing flag is `NOT_FOUND`
 * (`FLAG_NOT_FOUND`); a variant flag is `BAD_REQUEST`. `enabled: false` is an
 * answer.
 */
const flagsEvaluateProcedure = credentiallessProcedure("evaluate")
  .input(FlagsEvaluateInputSchema)
  .query(async ({ ctx, input }) => {
    const read = await ctx.evaluation.evaluate(input);
    switch (read.kind) {
      case "unknown-deployment": {
        throw unknownDeployment();
      }
      case "missing": {
        throw new TRPCError({ code: "NOT_FOUND", message: "FLAG_NOT_FOUND" });
      }
      case "type-mismatch":
      case "invalid": {
        throw new TRPCError({ code: "BAD_REQUEST", message: read.message });
      }
      case "value": {
        return { enabled: read.value };
      }
    }
  });

/** The evaluation listener's `/trpc`: `evaluation.snapshot`, `evaluation.evaluate`. */
export const flagsEvaluationRouter = t.router({
  evaluation: t.router({
    snapshot: flagsSnapshotProcedure,
    evaluate: flagsEvaluateProcedure,
  }),
});

export type FlagsEvaluationRouter = typeof flagsEvaluationRouter;
