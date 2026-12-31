import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { Hono, type HonoRequest } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { createShareHandler, MAX_SHARE_BYTES } from "#src/server/ios-share.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";

const Installation = z.object({ installationId: z.uuid().toLowerCase() });
const Registration = Installation.extend({
  token: z
    .string()
    .max(1024)
    .regex(/^(?:[\da-f]{2})+$/iu)
    .toLowerCase(),
  environment: z.enum(["sandbox", "production"]),
});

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
  return app;
}
