import type { Context } from "hono";
import { z } from "zod";
import type { ScopeName } from "#contract/schemas.ts";
import {
  BrowserIdpiBlockedError,
  BrowserNotFoundError,
  BrowserOperationError,
} from "#core/types.ts";
import { BrowserPolicyError } from "#security/policy.ts";

export type ScopeResolver = (request: Request) => ScopeName | null;

type RestErrorStatus = 400 | 403 | 404 | 409 | 422 | 500;

/** `code` is stable; `error` is for people. */
type RestErrorBody = {
  readonly error: string;
  readonly code: string;
  readonly retryable: boolean;
  readonly dispatched?: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
};

type RestError = {
  readonly status: RestErrorStatus;
  readonly body: RestErrorBody;
};

function mapOperationError(error: BrowserOperationError): RestError {
  return {
    status: error.status,
    body: {
      error: error.message,
      code: error.code,
      retryable: error.retryable,
      ...(error.dispatched === undefined
        ? {}
        : { dispatched: error.dispatched }),
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
}

function mapUnexpectedError(error: unknown): RestError {
  const message = error instanceof Error ? error.message : String(error);
  const netError = /\bnet::(?<name>ERR_[A-Z_]+)/u.exec(message)?.groups?.[
    "name"
  ];
  if (netError === undefined) {
    return {
      status: 500,
      body: { error: message, code: "internal", retryable: false },
    };
  }
  // A name that did not resolve proves no request reached the site.
  const unresolved = netError === "ERR_NAME_NOT_RESOLVED";
  return {
    status: 500,
    body: {
      error: message,
      code: "navigation_failed",
      retryable: unresolved,
      details: { netError, requestSent: unresolved ? false : "unknown" },
    },
  };
}

export function mapRestError(error: unknown): RestError {
  if (error instanceof BrowserOperationError) return mapOperationError(error);
  if (error instanceof BrowserPolicyError) {
    const forbidden = error.code === "FORBIDDEN";
    return {
      status: forbidden ? 403 : 400,
      body: {
        error: error.message,
        code: forbidden ? "forbidden" : "bad_request",
        retryable: false,
      },
    };
  }
  if (error instanceof BrowserIdpiBlockedError) {
    return {
      status: 403,
      body: { error: error.message, code: "idpi_blocked", retryable: false },
    };
  }
  if (error instanceof BrowserNotFoundError) {
    return {
      status: 404,
      body: { error: error.message, code: "not_found", retryable: false },
    };
  }
  if (error instanceof z.ZodError) {
    return {
      status: 400,
      body: {
        error: error.message,
        code: "invalid_request",
        retryable: false,
      },
    };
  }
  return mapUnexpectedError(error);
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
    const mapped = mapRestError(error);
    // The app's reporting middleware reads this for 5xx responses.
    if (error instanceof Error) c.error = error;
    return c.json(mapped.body, mapped.status);
  }
}
