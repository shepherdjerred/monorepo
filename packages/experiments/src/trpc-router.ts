import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  AmendExperimentSchema,
  CreateExperimentSchema,
  EditExperimentSchema,
  EvidenceExperimentSchema,
  EXPERIMENTS_MAX_BODY_BYTES,
  ExperimentIdSchema,
  ExperimentListQuerySchema,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
} from "./contract.ts";
import { ExperimentFailure, pacificDate } from "./domain.ts";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";

/** The machine scope that lets a first-party caller (toolkit) use the API. */
export const EXPERIMENTS_SCOPE = "experiments";

export type ExperimentsTRPCContext = ConsoleTRPCContext & {
  readonly store: ExperimentStore;
  readonly now: () => Date;
  readonly request: Request;
};

const FAILURE_CODES = {
  404: "NOT_FOUND",
  409: "CONFLICT",
  422: "UNPROCESSABLE_CONTENT",
} as const;

const { router, t } = createConsoleTRPC<ExperimentsTRPCContext>();

/**
 * Every procedure is an operator's or toolkit's. The identity schemes already
 * refused any request they could not name, so this narrows the caller to the
 * actor an audit event records and maps the domain's refusals to tRPC codes
 * (the statuses the REST routes answer with).
 */
const operatorProcedure = t.procedure.use(async ({ ctx, next }) => {
  const length = Number(ctx.request.headers.get("content-length") ?? 0);
  if (length > EXPERIMENTS_MAX_BODY_BYTES) {
    throw new TRPCError({
      code: "PAYLOAD_TOO_LARGE",
      message: "Request is too large",
    });
  }
  const { identity } = ctx;
  let actor: string;
  if (identity.kind === "viewer") {
    actor = identity.login;
  } else if (
    identity.kind === "machine" &&
    identity.scopes.includes(EXPERIMENTS_SCOPE)
  ) {
    actor = identity.id;
  } else {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Authenticated operator required",
    });
  }
  const result = await next({ ctx: { actor } });
  if (!result.ok && result.error.cause instanceof ExperimentFailure) {
    const failure = result.error.cause;
    throw new TRPCError({
      code: FAILURE_CODES[failure.status],
      message: failure.message,
      cause: failure,
    });
  }
  return result;
});

const IdInput = z.strictObject({ id: ExperimentIdSchema });

function idOf({ id }: z.output<typeof IdInput>): string {
  return id;
}

function commandInput<Input extends z.ZodType>(input: Input) {
  return z.strictObject({ id: ExperimentIdSchema, input });
}

function commit(
  ctx: ExperimentsTRPCContext & { readonly actor: string },
  write: ExperimentWrite,
) {
  const at = ctx.now();
  return ctx.store.write(write, {
    actor: ctx.actor,
    at: at.toISOString(),
    today: pacificDate(at),
  });
}

export const experimentsRouter = router({
  experiments: router({
    list: operatorProcedure
      .input(ExperimentListQuerySchema)
      .query(async ({ ctx, input }) => ({
        items: await ctx.store.list(input, pacificDate(ctx.now())),
      })),
    find: operatorProcedure.input(IdInput).query(async ({ ctx, input }) => {
      // `idOf` keeps oxlint from reading the store's `find` as `Array#find`.
      const experiment = await ctx.store.find(
        idOf(input),
        pacificDate(ctx.now()),
      );
      if (experiment === null) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Experiment not found",
        });
      }
      return experiment;
    }),
    create: operatorProcedure
      .input(CreateExperimentSchema)
      .mutation(({ ctx, input }) => commit(ctx, { kind: "create", input })),
    edit: operatorProcedure
      .input(commandInput(EditExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "edit", input } }),
      ),
    start: operatorProcedure
      .input(commandInput(StartExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "start", input } }),
      ),
    amend: operatorProcedure
      .input(commandInput(AmendExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "amend", input } }),
      ),
    link: operatorProcedure
      .input(commandInput(LinkExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "link", input } }),
      ),
    evidence: operatorProcedure
      .input(commandInput(EvidenceExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "evidence", input } }),
      ),
    review: operatorProcedure
      .input(commandInput(ReviewExperimentSchema))
      .mutation(({ ctx, input: { id, input } }) =>
        commit(ctx, { id, command: { kind: "review", input } }),
      ),
  }),
});

export type ExperimentsRouter = typeof experimentsRouter;
