import {
  PromotionHistoryResponseSchema,
  PromotionOverviewSchema,
  type PromotionOverview,
} from "@shepherdjerred/ops-model/promotion/model.ts";

type PromotionHistoryResponse = z.infer<typeof PromotionHistoryResponseSchema>;
import {
  RedditOutreachPostPageSchema,
  type RedditOutreachPostPage,
} from "@shepherdjerred/ops-model/promotion/reddit-outreach.ts";
import type { Hono, Context, Env } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type {
  PromotionHistoryInput,
  PromotionNewsReviewInput,
  PromotionRedditPostsInput,
} from "#shared/promotion-schema";
import {
  operatorRefusal,
  reportRequestFailure,
} from "#server/platform/error-reports";

export type VerifyPromotionOperator = (
  request: Request,
) => Promise<{ login: string } | { status: 401 | 403 | 503; error: string }>;

export type PromotionFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type PromotionHandlersOptions = {
  readonly baseUrl: string | undefined;
  readonly token: string;
  readonly verifyOperator?: VerifyPromotionOperator | undefined;
  readonly fetchImpl?: PromotionFetch | undefined;
};

export class PromotionProxyError extends Error {
  constructor(
    readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PromotionProxyError";
  }
}

export type PromotionHandlers = {
  readonly overview: (signal?: AbortSignal) => Promise<PromotionOverview>;
  readonly history: (
    input: PromotionHistoryInput,
    signal?: AbortSignal,
  ) => Promise<PromotionHistoryResponse>;
  readonly redditPosts: (
    input: PromotionRedditPostsInput,
    signal?: AbortSignal,
  ) => Promise<RedditOutreachPostPage>;
  readonly newsDraft: (
    date: string,
    request: Request,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  readonly newsReview: (
    input: PromotionNewsReviewInput,
    request: Request,
    signal?: AbortSignal,
  ) => Promise<unknown>;
};

const reviewPath = "/api/v1/promotion/news/review";
const MAX_REVIEW_BYTES = 24_000;
const limit = bodyLimit({ maxSize: MAX_REVIEW_BYTES });
const UpstreamErrorSchema = z.object({ error: z.string() });

async function resolvePromotionOperator(
  request: Request,
  verifyOperator: VerifyPromotionOperator | undefined,
): Promise<string> {
  const actor = await verifyOperator?.(request);
  if (actor === undefined) {
    throw new PromotionProxyError(503, "Operator verification unavailable");
  }
  if ("error" in actor) {
    throw new PromotionProxyError(actor.status, actor.error, {
      cause: operatorRefusal(actor),
    });
  }
  return actor.login;
}

export function createPromotionHandlers(
  options: PromotionHandlersOptions,
): PromotionHandlers {
  const sendFetch: PromotionFetch =
    options.fetchImpl ?? ((url, init) => fetch(url, init));

  async function requestJson(params: {
    readonly path: string;
    readonly search?: URLSearchParams;
    readonly method?: "GET" | "POST";
    readonly operator?: string;
    readonly body?: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly status: number; readonly payload: unknown }> {
    if (options.baseUrl === undefined) {
      throw new PromotionProxyError(503, "Promotion status is not configured");
    }
    const url = new URL(params.path, options.baseUrl);
    if (params.search !== undefined) {
      url.search = params.search.toString();
    }
    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal =
      params.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([params.signal, timeoutSignal]);
    let response: Response;
    try {
      response = await sendFetch(url, {
        method: params.method ?? "GET",
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(params.operator === undefined
            ? {}
            : { "x-storm-news-operator": params.operator }),
          ...(params.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(params.body === undefined ? {} : { body: params.body }),
        signal,
        redirect: "error",
      });
    } catch (error) {
      throw new PromotionProxyError(503, "Promotion status is unavailable", {
        cause: error,
      });
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = UpstreamErrorSchema.safeParse(payload);
      throw new PromotionProxyError(
        response.status,
        parsed.success
          ? parsed.data.error
          : `Promotion upstream returned HTTP ${String(response.status)}`,
      );
    }
    return { status: response.status, payload };
  }

  return {
    async overview(signal) {
      const { payload } = await requestJson({
        path: "/api/v1/promotion",
        ...(signal === undefined ? {} : { signal }),
      });
      return PromotionOverviewSchema.parse(payload);
    },

    async history(input, signal) {
      const search = new URLSearchParams();
      if (input.targetId !== undefined) search.set("targetId", input.targetId);
      if (input.batchId !== undefined) search.set("batchId", input.batchId);
      if (input.mode !== undefined) search.set("mode", input.mode);
      if (input.since !== undefined) search.set("since", input.since);
      if (input.cursor !== undefined) search.set("cursor", input.cursor);
      if (input.limit !== undefined) search.set("limit", String(input.limit));
      const { payload } = await requestJson({
        path: "/api/v1/promotion/history",
        search,
        ...(signal === undefined ? {} : { signal }),
      });
      return PromotionHistoryResponseSchema.parse(payload);
    },

    async redditPosts(input, signal) {
      const search = new URLSearchParams({
        runId: input.runId,
        offset: String(input.offset),
      });
      try {
        const { payload } = await requestJson({
          path: "/api/v1/promotion/reddit-posts",
          search,
          ...(signal === undefined ? {} : { signal }),
        });
        return RedditOutreachPostPageSchema.parse(payload);
      } catch (error) {
        // Preserve rolling-upgrade behavior: an older producer returning 404
        // means individual post decisions are unavailable for this run.
        if (error instanceof PromotionProxyError && error.status === 404) {
          return { status: "unavailable" };
        }
        throw error;
      }
    },

    async newsDraft(date, request, signal) {
      const operator = await resolvePromotionOperator(
        request,
        options.verifyOperator,
      );
      const { payload } = await requestJson({
        path: `/api/v1/promotion/news/${date}`,
        operator,
        ...(signal === undefined ? {} : { signal }),
      });
      return payload;
    },

    async newsReview(input, request, signal) {
      const operator = await resolvePromotionOperator(
        request,
        options.verifyOperator,
      );
      const serialized = JSON.stringify(input);
      if (new TextEncoder().encode(serialized).byteLength > MAX_REVIEW_BYTES) {
        throw new PromotionProxyError(413, "Payload too large");
      }
      const { payload } = await requestJson({
        path: reviewPath,
        method: "POST",
        operator,
        body: serialized,
        ...(signal === undefined ? {} : { signal }),
      });
      return payload;
    },
  };
}

export type PromotionRoutesExtra =
  | VerifyPromotionOperator
  | {
      readonly verifyOperator?: VerifyPromotionOperator | undefined;
      readonly fetchImpl?: PromotionFetch | undefined;
    };

export function registerPromotionRoutes<E extends Env>(
  app: Hono<E>,
  baseUrl: string | undefined,
  token: string,
  extra?: PromotionRoutesExtra,
) {
  const verifyOperator =
    typeof extra === "function" ? extra : extra?.verifyOperator;
  const sendFetch: PromotionFetch =
    (typeof extra === "function" ? undefined : extra?.fetchImpl) ??
    ((url, init) => fetch(url, init));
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
        const response = await sendFetch(url, {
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
        if (response.status >= 500) {
          reportRequestFailure(
            context,
            new Error(`Promotion answered HTTP ${String(response.status)}`),
            { upstream: "promotion" },
          );
        }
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
      } catch (error) {
        reportRequestFailure(context, error, { upstream: "promotion" });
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
