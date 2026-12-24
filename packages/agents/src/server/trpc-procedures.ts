import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import type { DispatchController } from "#domain/dispatch/dispatcher.ts";
import type { LlmGatewayUsageClient } from "#infrastructure/llm-gateway-usage.ts";
import type { AgentsArchive } from "#infrastructure/plan-store.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";

export type AgentsTRPCContext = ConsoleTRPCContext & {
  readonly repository: AgentsRepository;
  readonly archive: AgentsArchive;
  readonly usageClient: LlmGatewayUsageClient;
  readonly dispatcher: DispatchController;
  readonly now: () => Date;
  readonly enforceAuth: boolean;
};

const { router, publicProcedure } = createConsoleTRPC<AgentsTRPCContext>();

export { router, publicProcedure };

export function requireScopes(requiredScopes: readonly string[]) {
  return publicProcedure.use(async ({ ctx, next }) => {
    if (!ctx.enforceAuth) return next();
    if (ctx.identity.kind === "viewer") return next();
    if (ctx.identity.kind === "anonymous") {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }
    const allowed = requiredScopes.some(
      (scope) =>
        ctx.identity.kind === "machine" && ctx.identity.scopes.includes(scope),
    );
    if (!allowed) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Credential lacks required scope (${requiredScopes.join(" or ")})`,
      });
    }
    return next();
  });
}

export const readProcedure = requireScopes([
  "read",
  "hub",
  "device",
  "service",
]);
export const writeProcedure = requireScopes(["write", "device", "service"]);
export const opsProcedure = requireScopes([
  "ops",
  "scheduler",
  "service",
  "device",
]);
