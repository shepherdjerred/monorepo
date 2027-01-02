import { z } from "zod";
import type { Principal } from "#shared/contract.ts";
import { writeProcedure } from "#server/browser/trpc.ts";

export const Id = z.string().min(1);
export const ById = z.object({ id: Id });
export const ByDeploymentId = z.object({ deploymentId: Id });

function isJsonObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A request body exactly as the REST route receives it. Its handler validates
 * it, as REST's does, so both refuse the same bodies with the same message;
 * the type is what callers write.
 */
export const body = <T>() =>
  z.custom<T>(isJsonObject, "Request body must be a JSON object");

export const ofBody = (value: unknown) => () => Promise.resolve(value);

export const segment = (value: string) => encodeURIComponent(value);

/**
 * Shared builder for `{ id, body }` write procedures that check `ctx.writable`
 * on their REST twin before delegating to the shared route handler.
 */
export function idMutation<TBody, TResult>(
  bodySchema: z.ZodType<TBody>,
  restPath: (id: string) => string,
  handle: (
    principal: Principal,
    id: string,
    readBody: () => Promise<unknown>,
  ) => Promise<TResult>,
) {
  return writeProcedure
    .input(z.object({ id: Id, body: bodySchema }))
    .mutation(async ({ ctx, input }) => {
      await ctx.writable(restPath(input.id));
      return handle(ctx.principal, input.id, ofBody(input.body));
    });
}

/** The REST twin of each parameterized write, which the pause rule reads. */
export const rest = {
  deployment: (id: string, action: string) =>
    `/api/v1/deployments/${segment(id)}/${action}`,
  environment: (id: string, action: string) =>
    `/api/v1/environments/${segment(id)}/${action}`,
  recoveryIntent: (id: string, action: string) =>
    `/api/v1/recovery-intents/${segment(id)}/${action}`,
  workerRecovery: (id: string, action: string) =>
    `/api/v1/worker-recovery/${segment(id)}/${action}`,
  platformRecovery: (id: string, action: string) =>
    `/api/v1/platform-recovery/${segment(id)}/${action}`,
  contentRecovery: (id: string, action: string) =>
    `/api/v1/content-recovery/${segment(id)}/${action}`,
  forumBaseline: (id: string, action: string) =>
    `/api/v1/forum/baselines/${segment(id)}/${action}`,
};
