import type { Context } from "hono";
import { z } from "zod";
import type { ScopeName } from "#contract/schemas.ts";
import { BrowserIdpiBlockedError, BrowserNotFoundError } from "#core/types.ts";
import { BrowserPolicyError } from "#security/policy.ts";

export type ScopeResolver = (request: Request) => ScopeName | null;

export function mapRestErrorStatus(error: unknown): {
  status: 400 | 403 | 404 | 500;
  message: string;
} {
  if (error instanceof BrowserPolicyError) {
    return {
      status: error.code === "FORBIDDEN" ? 403 : 400,
      message: error.message,
    };
  }
  if (error instanceof BrowserIdpiBlockedError) {
    return { status: 403, message: error.message };
  }
  if (error instanceof BrowserNotFoundError) {
    return { status: 404, message: error.message };
  }
  if (error instanceof z.ZodError) {
    return { status: 400, message: error.message };
  }
  return {
    status: 500,
    message: error instanceof Error ? error.message : String(error),
  };
}

export async function readOptionalJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function withScope(
  c: Context,
  resolveScope: ScopeResolver,
  run: (scope: ScopeName) => Promise<Response>,
): Promise<Response> {
  const scope = resolveScope(c.req.raw);
  if (scope === null) return c.json({ error: "unauthorized" }, 401);
  try {
    return await run(scope);
  } catch (error) {
    const mapped = mapRestErrorStatus(error);
    // The app's reporting middleware reads this for 5xx responses.
    if (error instanceof Error) c.error = error;
    return c.json({ error: mapped.message }, mapped.status);
  }
}
