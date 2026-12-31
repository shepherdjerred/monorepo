import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { FlagsActor } from "./audit.ts";
import {
  archiveView,
  exceptionsView,
  historyView,
  metadataView,
} from "./audit-views.ts";
import type { FlagsPrincipal } from "./auth.ts";
import type { FlagsRepository } from "./repository.ts";
import { HISTORY_PAGE_LIMIT } from "./store-shared.ts";

/** The `/v1` management context: the authenticate middleware sets `principal`. */
export type FlagsManagementEnv = {
  Bindings: ConsoleEnv<{ principal: FlagsPrincipal }>["Bindings"];
  Variables: ConsoleEnv<{ principal: FlagsPrincipal }>["Variables"];
};

export const FLAGS_ACTOR_HEADER = "x-flags-actor";
const MACHINE_ACTOR_LABEL = /^[a-z0-9][a-z0-9._@-]{0,63}$/u;

const HistoryQuerySchema = z
  .strictObject({
    before: z.coerce.number().int().positive().optional(),
    cursor: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(HISTORY_PAGE_LIMIT).default(50),
  })
  .refine(
    (value) => value.before === undefined || value.cursor === undefined,
    "specify either before or cursor, not both",
  );

/**
 * The audit actor for a management write. A human is the verified tailnet
 * login and any `X-Flags-Actor` label is ignored. A machine's label is
 * advisory (every token holder shares one credential): a well-formed label is
 * recorded as sent, otherwise the write proceeds as `unknown` with a warning.
 * `where` names the request in that warning.
 */
export function actorOf(
  principal: FlagsPrincipal,
  label: string | undefined,
  where: { readonly method: string; readonly path: string },
): FlagsActor {
  if (principal.kind === "human") return { kind: "human", id: principal.login };
  if (label !== undefined && MACHINE_ACTOR_LABEL.test(label)) {
    return { kind: "machine", id: label };
  }
  console.warn(
    JSON.stringify({
      level: "warn",
      message: "machine write without a valid actor label",
      service: "flags",
      reason: label === undefined ? "missing" : "invalid",
      method: where.method,
      path: where.path,
    }),
  );
  return { kind: "machine", id: "unknown" };
}

/** `actorOf` for a `/v1` write: the principal and its `X-Flags-Actor` header. */
export function actorFor(c: Context<FlagsManagementEnv>): FlagsActor {
  return actorOf(c.get("principal"), c.req.header(FLAGS_ACTOR_HEADER), {
    method: c.req.method,
    path: c.req.path,
  });
}

function deploymentId(catalog: string, stage: string): string {
  return `${catalog}/${stage}`;
}

/** Read-only audit views; mounted on the management app only. */
export function registerAuditRoutes(
  app: Hono<FlagsManagementEnv>,
  store: FlagsRepository,
): void {
  app.get("/v1/deployments/:catalog/:stage/flags/:key/history", async (c) => {
    const id = deploymentId(c.req.param("catalog"), c.req.param("stage"));
    if ((await store.document(id)) === undefined) {
      return c.json({ error: "unknown deployment" }, 404);
    }
    const query = HistoryQuerySchema.parse(c.req.query());
    return c.json(
      await historyView(store, id, c.req.param("key"), {
        before: query.before ?? query.cursor,
        limit: query.limit,
      }),
    );
  });

  app.get("/v1/deployments/:catalog/:stage/metadata", async (c) => {
    const document = await store.document(
      deploymentId(c.req.param("catalog"), c.req.param("stage")),
    );
    return document === undefined
      ? c.json({ error: "unknown deployment" }, 404)
      : c.json(await metadataView(store, document));
  });

  app.get("/v1/archive", async (c) => c.json(await archiveView(store)));

  app.get("/v1/exceptions", async (c) => c.json(await exceptionsView(store)));
}
