import type { Hono } from "hono";
import { z } from "zod";
import type { Principal } from "#shared/contract.ts";
import {
  CompleteForumBaselineSchema,
  FailForumBaselineSchema,
  PublishForumBundleSchema,
  RequestForumBaselineSchema,
  QualifiedForumBundleQuerySchema,
} from "#shared/forum-contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { VerifyForumBundle } from "#infrastructure/forum/bundles.ts";
import type { InspectForumBaseline } from "#infrastructure/forum/baseline-settlement.ts";
import { DeliveryError } from "#domain/error.ts";

import { SubmittedWorkflowSchema } from "./handlers/execution-handlers.ts";

export function createForumHandlers(
  delivery: Delivery,
  options: {
    verifyBundle?: VerifyForumBundle;
    inspectBaseline?: InspectForumBaseline;
  },
) {
  return {
    qualifiedBundle(principal: Principal, rawQuery: unknown) {
      return delivery.qualifiedForumBundle(
        QualifiedForumBundleQuerySchema.parse(rawQuery),
        principal,
      );
    },
    async verifyDeploymentBaseline(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      z.object({})
        .strict()
        .parse(await readBody());
      if (options.inspectBaseline === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Independent authenticated forum runtime inspection is not provisioned",
        );
      return await delivery.verifyForumDeploymentBaseline(
        deploymentId,
        principal,
        options.inspectBaseline,
      );
    },
    async publishBundle(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.publishForumBundle(
        PublishForumBundleSchema.parse(await readBody()),
        principal,
      );
    },
    pendingBundles(principal: Principal) {
      return delivery.pendingForumBundles(principal);
    },
    async qualifyBundle(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      z.object({})
        .strict()
        .parse(await readBody());
      if (options.verifyBundle === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Independent private licensed bundle reader is not provisioned",
        );
      return await delivery.qualifyForumBundle(
        id,
        principal,
        options.verifyBundle,
      );
    },
    async requestBaseline(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.requestForumBaseline(
        RequestForumBaselineSchema.parse(await readBody()),
        principal,
      );
    },
    pendingBaselines(principal: Principal) {
      return delivery.pendingForumBaselines(principal);
    },
    baseline(principal: Principal, id: string) {
      return delivery.forumBaseline(id, principal);
    },
    async submittedBaseline(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const input = SubmittedWorkflowSchema.parse(await readBody());
      return await delivery.submittedForumBaseline(
        id,
        input.workflowId,
        principal,
      );
    },
    async completeBaseline(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      if (options.inspectBaseline === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Independent authenticated forum runtime inspection is not provisioned",
        );
      return await delivery.completeForumBaseline(
        id,
        CompleteForumBaselineSchema.parse(await readBody()),
        principal,
        options.inspectBaseline,
      );
    },
    async failBaseline(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const input = FailForumBaselineSchema.parse(await readBody());
      return await delivery.failForumBaseline(id, input.message, principal);
    },
  };
}
export type ForumHandlers = ReturnType<typeof createForumHandlers>;

export function registerForumRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: ForumHandlers) {
  app.get("/api/v1/forum/bundles/qualified", async (c) =>
    c.json(await handlers.qualifiedBundle(c.get("principal"), c.req.query())),
  );
  app.post("/api/v1/deployments/:id/forum-baseline-check", async (c) =>
    c.json(
      await handlers.verifyDeploymentBaseline(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/forum/bundles", async (c) =>
    c.json(
      await handlers.publishBundle(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
  app.get("/api/v1/forum/bundles/pending", async (c) =>
    c.json(await handlers.pendingBundles(c.get("principal"))),
  );
  app.post("/api/v1/forum/bundles/:id/qualify", async (c) =>
    c.json(
      await handlers.qualifyBundle(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/forum/baselines", async (c) =>
    c.json(
      await handlers.requestBaseline(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
  app.get("/api/v1/forum/baselines/pending", async (c) =>
    c.json(await handlers.pendingBaselines(c.get("principal"))),
  );
  app.get("/api/v1/forum/baselines/:id", async (c) =>
    c.json(await handlers.baseline(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/forum/baselines/:id/submitted", async (c) =>
    c.json(
      await handlers.submittedBaseline(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/forum/baselines/:id/complete", async (c) =>
    c.json(
      await handlers.completeBaseline(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/forum/baselines/:id/fail", async (c) =>
    c.json(
      await handlers.failBaseline(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
