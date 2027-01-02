import { reportServerError } from "@shepherdjerred/errors-config/server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  Acknowledgement,
  CodeRequest,
  PlayerId,
  Snapshot,
} from "#account/contract.ts";
import { bearerMatches } from "./auth.ts";
import { snapshotProblem } from "./catalog.ts";
import type { ChangeQueue } from "./change-queue.ts";
import type { Codes } from "./codes/codes.ts";
import { attachRequestMetrics, type StormAccountMetrics } from "./metrics.ts";

const Wait = z
  .string()
  .regex(/^(?:\d|[12]\d|30)$/u)
  .transform(Number);

/** The game server is the only caller, so the reason goes back to its report. */
function invalidSnapshot(c: Context, reason: string) {
  const bounded = reason.slice(0, 500);
  console.error(`Storm Account refused a settings snapshot: ${bounded}`);
  return c.json({ error: "invalid_snapshot", reason: bounded }, 400);
}

export type InternalAppOptions = {
  readonly metrics?: StormAccountMetrics;
  readonly reportError?: (error: unknown) => void;
};

export function internalApp(
  queue: ChangeQueue,
  token: string,
  codes: Codes,
  metricsOrOptions?: StormAccountMetrics | InternalAppOptions,
) {
  const metrics =
    metricsOrOptions === undefined
      ? undefined
      : "register" in metricsOrOptions
        ? metricsOrOptions
        : metricsOrOptions.metrics;
  const reportError =
    metricsOrOptions !== undefined && !("register" in metricsOrOptions)
      ? (metricsOrOptions.reportError ?? reportServerError)
      : reportServerError;
  const app = new Hono();
  if (metrics !== undefined) {
    attachRequestMetrics(app, metrics, "internal");
  }
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/healthz", (c) => c.text("ok"));
  app.use("/internal/v1/*", async (c, next) => {
    if (!bearerMatches(c.req.header("Authorization"), token)) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ error: "unauthorized" }, 401);
    }
    return next();
  });
  app.route("/internal/v1/codes", codeRequests(codes));
  app.use("/internal/v1/*", bodyLimit({ maxSize: 64 * 1024 }));
  app.onError((error, c) => {
    reportError(error);
    console.error("Storm Account internal request failed");
    return c.json({ error: "internal_error" }, 500);
  });

  app.put("/internal/v1/players/:uuid/settings", async (c) => {
    const id = PlayerId.safeParse(c.req.param("uuid"));
    if (!id.success) return invalidSnapshot(c, "player ID is not a UUID");
    const body = Snapshot.safeParse(await jsonIn(c));
    if (!body.success) {
      const paths = body.error.issues.map((issue) => issue.path.join("."));
      return invalidSnapshot(
        c,
        `invalid field ${paths.map((path) => path || "(body)").join(", ")}`,
      );
    }
    const problem = snapshotProblem(body.data);
    if (problem !== null) return invalidSnapshot(c, problem);
    queue.store.replaceSnapshot(id.data.toLowerCase(), body.data);
    return c.body(null, 204);
  });

  app.get("/internal/v1/changes", async (c) => {
    const wait = Wait.safeParse(c.req.query("wait") ?? "0");
    if (!wait.success) return c.json({ error: "invalid_wait" }, 400);
    const cursor = z.uuid().optional().safeParse(c.req.query("after"));
    if (!cursor.success) return c.json({ error: "invalid_cursor" }, 400);
    const afterSequence =
      cursor.data === undefined
        ? 0
        : queue.store.changeSequence(cursor.data.toLowerCase());
    if (afterSequence === null) return c.json({ error: "unknown_cursor" }, 404);
    const changes = await queue.poll(
      wait.data,
      c.req.raw.signal,
      afterSequence,
    );
    if (changes === null) {
      c.header("Retry-After", "1");
      return c.json({ error: "poll_limit" }, 503);
    }
    return c.json({ version: 1, changes });
  });

  app.get("/internal/v1/notices", (c) => {
    const cursor = z.uuid().optional().safeParse(c.req.query("after"));
    if (!cursor.success) return c.json({ error: "invalid_cursor" }, 400);
    const notices = queue.store.notices.waiting(cursor.data?.toLowerCase());
    return notices === null
      ? c.json({ error: "unknown_cursor" }, 404)
      : c.json({ version: 1, notices });
  });

  app.post("/internal/v1/notices/:id/ack", (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "invalid_acknowledgement" }, 400);
    queue.store.notices.seen(id.data.toLowerCase());
    return c.body(null, 204);
  });

  app.post("/internal/v1/changes/:id/ack", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    const body = Acknowledgement.safeParse(await jsonIn(c));
    if (!id.success || !body.success)
      return c.json({ error: "invalid_acknowledgement" }, 400);
    switch (queue.store.acknowledge(id.data.toLowerCase(), body.data)) {
      case "ok":
        return c.body(null, 204);
      case "missing":
        return c.json({ error: "unknown_change" }, 404);
      case "conflict":
        return c.json({ error: "acknowledgement_conflict" }, 409);
      case "invalid":
        return c.json({ error: "invalid_applied_value" }, 400);
    }
  });
  return app;
}

/** The body, or null if it is not JSON, which every schema here refuses. */
async function jsonIn(c: Context): Promise<unknown> {
  const body: unknown = await c.req.json().catch(() => null);
  return body;
}

/** The game asks for codes here, and cancels them. */
function codeRequests(codes: Codes) {
  const app = new Hono<{ Variables: { drops: number } }>();
  // Before the limit, which may wait for the whole body.
  app.use(async (c, next) => {
    c.set("drops", codes.drops);
    await next();
  });
  app.use(bodyLimit({ maxSize: 64 * 1024 }));

  // Neither answer may repeat the link, because the game logs what it gets.
  app.post("/", async (c) => {
    const body = CodeRequest.safeParse(await jsonIn(c));
    if (!body.success) return c.json({ error: "invalid_link" }, 400);
    const issued = await codes.issue(body.data.link, c.get("drops"));
    switch (issued.status) {
      case "issued":
        return c.json({
          version: 1,
          code: issued.code,
          expiresAt: issued.expiresAt,
        });
      case "invalid":
        return c.json({ error: "invalid_link" }, 400);
      case "off":
        return c.json({ error: "codes_off" }, 409);
      case "busy":
        return c.json({ error: "too_many_requests" }, 429);
      case "full":
        return c.json({ error: "codes_full" }, 503);
    }
  });

  // The game has a flag of its own that this service cannot read.
  app.delete("/", (c) => {
    codes.drop();
    return c.body(null, 204);
  });
  return app;
}
