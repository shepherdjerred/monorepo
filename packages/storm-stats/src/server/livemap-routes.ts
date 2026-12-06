import type { Hono } from "hono";
import { verifyBearerToken } from "./config.ts";
import { readBoundedBodyText } from "./http-body.ts";
import {
  LiveMapPresencePayloadSchema,
  resolveLiveMapCorsOrigin,
  type LiveMapPresenceCache,
} from "./livemap-presence.ts";

export type LiveMapLocateRouteOptions = {
  readonly liveMapPresence?: LiveMapPresenceCache;
  readonly liveMapHmacSecret?: string;
  readonly allowDevCors?: boolean;
  readonly now: () => Date;
};

export type LiveMapPresenceIngestOptions = {
  readonly ingestToken: string;
  readonly ingestEnabled: () => Promise<boolean>;
  readonly maxBytes: number;
  readonly liveMapPresence?: LiveMapPresenceCache;
  readonly now: () => Date;
};

export function registerLiveMapLocateRoutes(
  app: Hono,
  options: LiveMapLocateRouteOptions,
): void {
  const allowDevCors = options.allowDevCors === true;

  app.options("/api/v1/livemap/locate-me", (c) => {
    const allowedOrigin = resolveLiveMapCorsOrigin(
      c.req.header("origin"),
      c.req.header("host"),
      allowDevCors,
    );
    c.header("Vary", "Origin");
    c.header("Cache-Control", "no-store");
    if (allowedOrigin === null) {
      return c.json({ error: "Origin not allowed" }, 403);
    }
    c.header("Access-Control-Allow-Origin", allowedOrigin);
    c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Accept, Content-Type");
    c.header("Access-Control-Max-Age", "600");
    return c.body(null, 204);
  });

  app.get("/api/v1/livemap/locate-me", (c) => {
    const allowedOrigin = resolveLiveMapCorsOrigin(
      c.req.header("origin"),
      c.req.header("host"),
      allowDevCors,
    );
    c.header("Vary", "Origin");
    c.header("Cache-Control", "no-store");
    if (allowedOrigin !== null) {
      c.header("Access-Control-Allow-Origin", allowedOrigin);
    }
    if (
      options.liveMapPresence === undefined ||
      options.liveMapHmacSecret === undefined
    ) {
      return c.json({ matches: [] }, 200);
    }
    const matches = options.liveMapPresence.matchIp(
      options.liveMapHmacSecret,
      c.req.header("cf-connecting-ip"),
      options.now(),
    );
    return c.json({ matches }, 200);
  });
}

export function registerLiveMapPresenceIngestRoute(
  app: Hono,
  options: LiveMapPresenceIngestOptions,
): void {
  app.put("/api/v1/livemap-presence", async (c) => {
    const authorized = verifyBearerToken(
      c.req.header("authorization"),
      options.ingestToken,
    );
    if (!authorized) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    if (!(await options.ingestEnabled())) {
      return c.json({ error: "Ingest temporarily disabled" }, 503);
    }

    const bodyResult = await readBoundedBodyText(c.req.raw, options.maxBytes);
    if (bodyResult.kind === "too_large") {
      return c.json({ error: "Payload exceeds maximum size limit" }, 413);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyResult.text);
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }

    const parsed = LiveMapPresencePayloadSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid livemap presence payload",
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        400,
      );
    }

    options.liveMapPresence?.replace(
      parsed.data.players,
      options.now().getTime(),
    );
    return c.json({ ok: true, count: parsed.data.players.length }, 200);
  });
}
