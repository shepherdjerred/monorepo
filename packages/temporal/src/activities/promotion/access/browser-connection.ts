import { z } from "zod/v4";
import { PromotionBrowserHttpError } from "./browser-http-error.ts";

export type PromotionBrowserConnection = { baseUrl: string; token: string };

type RequestOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  signal: AbortSignal;
};

/** Sends one request to the browser service's `/v1` API. Never retries. */
export async function requestPromotionBrowser(
  connection: PromotionBrowserConnection,
  suffix: string,
  options: RequestOptions,
): Promise<Response> {
  const { body, signal } = options;
  return await fetch(`${connection.baseUrl}${suffix}`, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      authorization: `Bearer ${connection.token}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  });
}

export async function browserHttpError(
  suffix: string,
  response: Response,
): Promise<PromotionBrowserHttpError> {
  return new PromotionBrowserHttpError(
    suffix,
    response.status,
    await response.text(),
  );
}

const PageResponseSchema = z.object({
  httpStatus: z.number().int().optional(),
  retryAfter: z.string().optional(),
});

/** The site's own answer to a navigation, which the service passes through. */
export function pageRateLimit(
  raw: unknown,
): { retryAfter: string | null } | null {
  const page = PageResponseSchema.parse(raw);
  return page.httpStatus === 429
    ? { retryAfter: page.retryAfter ?? null }
    : null;
}
