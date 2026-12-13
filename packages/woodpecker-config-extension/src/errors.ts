import type { Hono } from "hono";

/** Parse a signed request body; malformed JSON is an expected input error. */
export function parseSignedPayload(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** Report unexpected failures without exposing request data to callers. */
export function registerErrorBoundary(
  app: Hono,
  reportError?: (error: unknown) => void,
): void {
  app.onError((error, context) => {
    reportError?.(error);
    console.error("CI config extension request failed");
    return context.json({ error: "internal server error" }, 500);
  });
}
