import type { Hono } from "hono";
import { z } from "zod";
import {
  BatchWorkerRetirementClaimSchema,
  ExecutorIdentitySchema,
  WorkerRetirementClaimSchema,
  type AnyWorkerRetirementClaim,
  type ExecutorIdentity,
  type Principal,
} from "#shared/contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  EXECUTOR_CAPABILITIES_HEADER,
  PROVES_SOURCE_ACCEPTANCE,
} from "#shared/model/record-contract.ts";
import { AttestationRequestSchema } from "#shared/model/route-contract.ts";

/** The executor names itself on claim and lease renewal so ownership is never transferred silently (model D7). */
const ClaimBodySchema = z
  .object({ executor: ExecutorIdentitySchema.optional() })
  .loose();

export type ClaimDeploymentRequest =
  | { executor?: ExecutorIdentity }
  | (AnyWorkerRetirementClaim & { executor?: ExecutorIdentity });

export function createClaimHandlers(
  delivery: Delivery,
  enabled: (id: string) => Promise<void>,
) {
  return {
    async claim(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
      capabilities?: string,
    ) {
      requireScope(principal, "execute");
      const detail = await delivery.detail(id);
      await enabled(detail.environment.id);
      const { executor, ...proof } = ClaimBodySchema.parse(await readBody());
      const parsed = z
        .union([
          z.object({}).strict(),
          WorkerRetirementClaimSchema,
          BatchWorkerRetirementClaimSchema,
        ])
        .parse(proof);
      const retirement = z
        .union([WorkerRetirementClaimSchema, BatchWorkerRetirementClaimSchema])
        .safeParse(parsed);
      return await delivery.claim(
        detail.deployment.id,
        principal,
        retirement.success ? retirement.data : undefined,
        executor,
        {
          provesSourceAcceptance: (capabilities ?? "")
            .split(",")
            .some((entry) => entry.trim() === PROVES_SOURCE_ACCEPTANCE),
        },
      );
    },
    async handoff(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const executor = ExecutorIdentitySchema.parse(await readBody());
      return await delivery.handOff(id, executor, principal);
    },
    // The successor executor claims the handoff marker before continuing (D8).
    async successor(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const executor = ExecutorIdentitySchema.parse(await readBody());
      return await delivery.claimHandoff(id, executor, principal);
    },
    async attest(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.attestStage(
        id,
        AttestationRequestSchema.parse(await readBody()),
        principal,
      );
    },
    async renewLease(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const executor = ExecutorIdentitySchema.parse(await readBody());
      return await delivery.renewLease(id, executor, principal);
    },
  };
}
export type ClaimHandlers = ReturnType<typeof createClaimHandlers>;

export function registerClaimRoute<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: ClaimHandlers) {
  app.post("/api/v1/deployments/:id/claim", async (c) =>
    c.json(
      await handlers.claim(
        c.get("principal"),
        c.req.param("id"),
        async () => {
          const raw = await c.req.text();
          return raw.trim() === "" ? {} : (JSON.parse(raw) as unknown);
        },
        c.req.header(EXECUTOR_CAPABILITIES_HEADER),
      ),
    ),
  );
  app.post("/api/v1/deployments/:id/handoff", async (c) =>
    c.json(
      await handlers.handoff(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/deployments/:id/successor", async (c) =>
    c.json(
      await handlers.successor(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/deployments/:id/attestations", async (c) =>
    c.json(
      await handlers.attest(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/deployments/:id/lease", async (c) =>
    c.json(
      await handlers.renewLease(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
