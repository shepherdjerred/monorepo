import type { Env, Hono } from "hono";
import { z } from "zod";
import { SupportCounts } from "#shared/support-counts";
import type { VerifyPromotionOperator } from "./promotion-routes.ts";

const upstream = "http://support.support.svc.cluster.local:7486/trpc/hubCounts";
const ResponseSchema = z.object({ result: z.object({ data: SupportCounts }) });

export function registerSupportRoutes<E extends Env>(
  app: Hono<E>,
  token: string | undefined,
  verify: VerifyPromotionOperator | undefined,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): void {
  app.get("/api/support/counts", async (c) => {
    c.header("Cache-Control", "private, no-store");
    if (verify === undefined) {
      return c.json({ error: "Operator required" }, 403);
    }
    const viewer = await verify(c.req.raw);
    if ("status" in viewer)
      return c.json({ error: viewer.error }, viewer.status);
    if (token === undefined)
      return c.json({ error: "Support is unavailable" }, 404);
    try {
      const response = await request(upstream, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const data = ResponseSchema.safeParse(await response.json());
        if (data.success) return c.json(data.data.result.data);
      }
    } catch {
      // A failed Support read leaves the rest of the Hub overview usable.
    }
    return c.json({ error: "Support counts unavailable" }, 503);
  });
}
