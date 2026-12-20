import type { MiddlewareHandler } from "hono";
import { notifyCommittedWrite } from "#server/notify-write.ts";

export function mediaRequestContext(
  dependencies: Parameters<typeof notifyCommittedWrite>[0],
): MiddlewareHandler<{ Variables: { requestId: string } }> {
  return async (c, next) => {
    const id = crypto.randomUUID();
    c.set("requestId", id);
    c.header("X-Request-ID", id);
    c.header("Cache-Control", "no-store");
    await next();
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
