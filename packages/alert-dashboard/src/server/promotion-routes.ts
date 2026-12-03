import type { Hono, Context, Env } from "hono";
import { bodyLimit } from "hono/body-limit";

export type VerifyPromotionOperator = (
  request: Request,
) => Promise<{ login: string } | { status: 401 | 403 | 503; error: string }>;

const reviewPath = "/api/v1/promotion/news/review";
const limit = bodyLimit({ maxSize: 24_000 });

export function registerPromotionRoutes(
  app: Hono,
  baseUrl: string | undefined,
  token: string,
  verifyOperator?: VerifyPromotionOperator,
) {
  app.all("/api/v1/promotion", forward);
  app.all("/api/v1/promotion/*", forward);
  async function forward(context: Context<Env, string>) {
    const method = context.req.method;
    const review = context.req.path === reviewPath && method === "POST";
    const draft = /^\/api\/v1\/promotion\/news\/\d{4}-\d{2}-\d{2}$/.test(
      context.req.path,
    );
    if (method !== "GET" && !review)
      return context.json({ error: "Read only" }, 405);
    if (baseUrl === undefined)
      return context.json({ error: "Promotion status is not configured" }, 503);
    if (
      !review &&
      !draft &&
      !/^\/api\/v1\/promotion(?:\/(?:history|reddit-posts|evidence\/[a-f0-9]{64}))?$/.test(
        context.req.path,
      )
    )
      return context.json({ error: "Not found" }, 404);
    let operator: string | undefined;
    if (review || draft) {
      const actor = await verifyOperator?.(context.req.raw);
      if (actor === undefined)
        return context.json(
          { error: "Operator verification unavailable" },
          503,
        );
      if ("error" in actor)
        return context.json({ error: actor.error }, actor.status);
      operator = actor.login;
    }
    async function send(body?: string) {
      try {
        const url = new URL(context.req.path, baseUrl);
        url.search = new URL(context.req.url).search;
        const response = await fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(operator === undefined
              ? {}
              : { "x-storm-news-operator": operator }),
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body }),
          signal: AbortSignal.timeout(15_000),
          redirect: "error",
        });
        return new Response(response.body, {
          status: response.status,
          headers: {
            "Content-Type":
              response.headers.get("content-type") ?? "application/json",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            ...(operator === undefined ? {} : { "Cache-Control": "no-store" }),
          },
        });
      } catch {
        return context.json({ error: "Promotion status is unavailable" }, 503);
      }
    }
    if (!review) return await send();
    return (
      (await limit(context, async () => {
        context.res = await send(await context.req.text());
      })) ?? context.res
    );
  }
}
