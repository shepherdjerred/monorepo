import type { MiddlewareHandler } from "hono";
import { notifyCommittedWrite } from "#server/notify-write.ts";
import type { RequestTelemetry } from "./request-telemetry.ts";

export function mediaRequestContext(
  dependencies: Parameters<typeof notifyCommittedWrite>[0] & {
    telemetry?: RequestTelemetry;
  },
): MiddlewareHandler<{ Variables: { requestId: string } }> {
  return async (c, next) => {
    const id = crypto.randomUUID();
    c.set("requestId", id);
    c.header("X-Request-ID", id);
    c.header("Cache-Control", "no-store");
    const finish = dependencies.telemetry?.start(c, id);
    await next();
    finish?.();
    if (
      !["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
      c.res.status >= 200 &&
      c.res.status < 300 &&
      dependencies.afterWrite !== undefined
    ) {
      void notifyCommittedWrite(dependencies, id);
    }
  };
}
