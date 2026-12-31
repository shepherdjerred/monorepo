import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { Hono, type HonoRequest } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { createShareHandler, MAX_SHARE_BYTES } from "#src/server/ios-share.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";
import {
  approvalForMessage,
  embeddedApprovalId,
  mobileRequestTurn,
  mobileRunAnswer,
  mobileRunStatus,
  mobileRunUpdatedAt,
} from "#src/store/ios-run-state.ts";

const Installation = z.object({ installationId: z.uuid().toLowerCase() });
const Registration = Installation.extend({
  token: z
    .string()
    .max(1024)
    .regex(/^(?:[\da-f]{2})+$/iu)
    .toLowerCase(),
  environment: z.enum(["sandbox", "production"]),
});
const RouteId = z.string().regex(/^[\w-]{1,128}$/u);
const ActivityRegistration = Registration.extend({
  activityId: RouteId,
  sessionId: RouteId,
  messageId: RouteId,
});
const ActivityInstallation = Installation.extend({ activityId: RouteId });
const LiveActivityLifetimeMs = 8 * 60 * 60 * 1000;

async function readIosRequest(ctx: IrisRouterContext, id: string) {
  const { store, runner } = ctx;
  const share = store.ios.getShare(id);
  if (share?.accepted !== 1 || store.getSession(share.sessionId) === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Iris could not find that request.",
    });
  }
  const { sessionId } = share;
  const state = await store.loadSessionState(sessionId);
  const { user, answer } = mobileRequestTurn(state.messages, id);
  if (answer === undefined) {
    // An accepted steer can still be queued while the current reply runs.
    const queued = runner
      .getQueuedSteers(sessionId)
      .some((steer) => steer.id === id);
    return {
      sessionId,
      status: queued ? "running" : "failed",
      answer: null,
      updatedAt: user?.updatedAt ?? new Date().toISOString(),
    };
  }
  const approvals = store.approvals.listPendingApprovals();
  const status = mobileRunStatus(
    answer,
    state,
    approvals,
    runner.getActiveRunInfo(sessionId)?.messageId !== answer.id,
  );
  const approval =
    status === "needsYou" ? approvalForMessage(answer, approvals) : undefined;
  const approvalId =
    status === "needsYou"
      ? (approval?.id ?? embeddedApprovalId(answer))
      : undefined;
  return {
    sessionId,
    status,
    answer: status === "done" ? mobileRunAnswer(answer) : null,
    updatedAt: mobileRunUpdatedAt(answer, state, status, approval),
    ...(approvalId === undefined
      ? {}
      : {
          approvalRef: store.ios.approvalRef(sessionId, approvalId),
        }),
  };
}

async function registerActivity(
  ctx: IrisRouterContext,
  input: z.infer<typeof ActivityRegistration>,
) {
  const { store, runner } = ctx;
  const { sessionId, messageId } = input;
  if (store.getSession(sessionId) === null) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Iris could not find that run.",
    });
  }
  const before = await store.loadSessionState(sessionId);
  if (
    !before.messages.some(
      (message) => message.id === messageId && message.role === "assistant",
    )
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Iris could not find that run.",
    });
  }
  const activity = await store.ios.registerActivity({
    ...input,
    expiresAt: Date.now() + LiveActivityLifetimeMs,
  });
  // Register first so an event occurring during this read can also reach the device.
  const after = await store.loadSessionState(sessionId);
  const message = after.messages.find((item) => item.id === activity.messageId);
  const status =
    message === undefined
      ? "failed"
      : mobileRunStatus(
          message,
          after,
          store.approvals.listPendingApprovals(),
          runner.getActiveRunInfo(sessionId)?.messageId !== activity.messageId,
        );
  await store.apns.updateActivity(activity, {
    status,
    updatedAt: new Date().toISOString(),
  });
}

async function readJson(request: HonoRequest): Promise<unknown> {
  try {
    const value: unknown = await request.json();
    return value;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function readShareForm(request: HonoRequest): Promise<FormData | null> {
  const mediaType = request.header("Content-Type");
  if (mediaType?.startsWith("multipart/form-data") !== true) return null;
  try {
    return await request.formData();
  } catch (error) {
    if (
      error instanceof TypeError &&
      "code" in error &&
      error.code === "ERR_FORMDATA_PARSE_ERROR"
    ) {
      return null;
    }
    throw error;
  }
}

export function createIosRoutes(ctx: IrisRouterContext) {
  const app = new Hono();
  const { config, store } = ctx;
  const share = createShareHandler(ctx);
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // Trust the identity checked by the parent middleware only behind the
    // loopback proxy. A directly exposed daemon could receive spoofed headers.
    if (
      !["127.0.0.1", "::1", "localhost"].includes(config.host) ||
      (config.operatorLogins.length === 0 && !config.fixtureMode)
    ) {
      return c.json({ error: "Tailscale operator login required." }, 403);
    }
    // These endpoints are used by URLSession, never browser form posts.
    if (
      c.req.header("Origin") !== undefined ||
      c.req.header("Sec-Fetch-Site") === "cross-site"
    ) {
      return c.json({ error: "Native requests only." }, 403);
    }
    return next();
  });
  app.onError((error, c) => {
    if (error instanceof TRPCError) {
      return Response.json(
        { error: error.message },
        { status: getHTTPStatusCodeFromError(error) },
      );
    }
    return c.json({ error: "Iris could not complete the request." }, 500);
  });

  app.get("/destinations", (c) =>
    c.json({
      sessions: store
        .listSessions()
        .filter((session) => session.archivedAt === null)
        .map(({ id, title }) => ({
          id,
          title,
          activeStreamId: ctx.runner.getActiveRunInfo(id)?.streamId ?? null,
        })),
    }),
  );
  app.post(
    "/share",
    bodyLimit({
      maxSize: MAX_SHARE_BYTES + 2 * 1024 * 1024,
      onError: (c) => c.json({ error: "Share is too large." }, 413),
    }),
    async (c) => {
      const form = await readShareForm(c.req);
      if (form === null) {
        return c.json({ error: "Expected multipart form data." }, 400);
      }
      return c.json({ sessionId: await share(form) });
    },
  );
  app.get("/requests/:id", async (c) => {
    const id = Installation.shape.installationId.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invalid request ID." }, 400);
    return c.json(await readIosRequest(ctx, id.data));
  });
  app.get("/approvals/:ref", async (c) => {
    const ref = Installation.shape.installationId.safeParse(c.req.param("ref"));
    if (!ref.success)
      return c.json({ error: "Invalid approval reference." }, 400);
    const route = store.ios.approvalRoute(ref.data);
    if (route === null)
      return c.json({ error: "Iris could not find that approval." }, 404);
    const approvals = await ctx.broker.listPendingApprovals();
    const pending = approvals.some(
      (approval) =>
        approval.id === route.approvalId &&
        approval.sessionId === route.sessionId,
    );
    return c.json({
      sessionId: route.sessionId,
      approvalId: pending ? route.approvalId : null,
    });
  });

  app.use("/push/*", async (c, next) => {
    if (config.operatorLogins.length === 0) {
      return c.json({ error: "Tailscale operator login required." }, 403);
    }
    return next();
  });
  app.use(
    "/push/*",
    bodyLimit({
      maxSize: 4096,
      onError: (c) => c.json({ error: "Push request is too large." }, 413),
    }),
  );
  app.post("/push/register", async (c) => {
    const device = Registration.safeParse(await readJson(c.req));
    if (!device.success)
      return c.json({ error: "Invalid APNs registration." }, 400);
    if (!(await store.apns.configured())) {
      return c.json({ error: "Apple push is not configured." }, 503);
    }
    await store.ios.register(device.data);
    return c.json({ ok: true });
  });
  app.post("/push/unregister", async (c) => {
    const input = Installation.safeParse(await readJson(c.req));
    if (!input.success) return c.json({ error: "Invalid installation." }, 400);
    store.ios.unregister(input.data.installationId);
    return c.json({ ok: true });
  });
  app.post("/push/test", async (c) => {
    const input = Installation.safeParse(await readJson(c.req));
    if (!input.success) return c.json({ error: "Invalid installation." }, 400);
    const device = store.ios
      .devices()
      .find((item) => item.installationId === input.data.installationId);
    if (device === undefined)
      return c.json({ error: "Register this device first." }, 404);
    if (!(await store.apns.configured())) {
      return c.json({ error: "Apple push is not configured." }, 503);
    }
    let sent: boolean;
    try {
      sent = await store.apns.send(device, { kind: "test", sessionId: "home" });
    } catch (error) {
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: "Apple did not accept the notification.",
        cause: error,
      });
    }
    if (!sent)
      return c.json({ error: "Apple did not accept the notification." }, 502);
    return c.json({ ok: true });
  });
  app.post("/push/activity/register", async (c) => {
    const input = ActivityRegistration.safeParse(
      await c.req.json<unknown>().catch(() => null),
    );
    if (!input.success)
      return c.json({ error: "Invalid Live Activity registration." }, 400);
    if (!(await store.apns.configured())) {
      return c.json({ error: "Apple push is not configured." }, 503);
    }
    await registerActivity(ctx, input.data);
    return c.json({ ok: true });
  });
  app.post("/push/activity/unregister", async (c) => {
    const input = ActivityInstallation.safeParse(
      await c.req.json<unknown>().catch(() => null),
    );
    if (!input.success) return c.json({ error: "Invalid Live Activity." }, 400);
    store.ios.unregisterActivity(
      input.data.installationId,
      input.data.activityId,
    );
    return c.json({ ok: true });
  });
  return app;
}
