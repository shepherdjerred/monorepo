import {
  consoleErrorReportingFromEnv,
  createConsoleServer,
  reportRejectedMachine,
  type ConsoleEnv,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import { routePath } from "hono/route";
import type { Registry } from "prom-client";
import {
  SendMessageRequestSchema,
  type SendMessageRequest,
} from "@shepherdjerred/mail/shared/contract.ts";
import { authenticateBearerClient } from "./auth.ts";
import { apiRouter, mailClientIdentity } from "./api-router.ts";
import { submitMessage, type SendDependencies } from "./send-operations.ts";

const MAX_HTTP_BODY_BYTES = 26 * 1024 * 1024;

export type HttpApiDependencies = SendDependencies & {
  /**
   * Where `mail_api_http_request_duration_seconds` is registered (and what
   * this listener's own `/metrics` renders). @default a new registry
   */
  readonly registry?: Registry;
  readonly port?: number;
  readonly hostname?: string;
};

type JsonBodyReadResult =
  | { readonly kind: "ok"; readonly parsed: unknown }
  | { readonly kind: "too_large" }
  | { readonly kind: "invalid_json" };

async function readBoundedJsonPayload(
  request: Request,
  maxBytes: number,
): Promise<JsonBodyReadResult> {
  const declaredBytes = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
    return { kind: "too_large" };
  }
  if (request.body === null) {
    return { kind: "invalid_json" };
  }
  const byteChunks: Uint8Array[] = [];
  let accumulatedBytes = 0;
  const streamReader = request.body.getReader();
  try {
    let chunk = await streamReader.read();
    while (!chunk.done) {
      accumulatedBytes += chunk.value.byteLength;
      if (accumulatedBytes > maxBytes) {
        await streamReader.cancel();
        return { kind: "too_large" };
      }
      byteChunks.push(chunk.value);
      chunk = await streamReader.read();
    }
  } finally {
    streamReader.releaseLock();
  }
  try {
    const bodyString = Buffer.concat(byteChunks, accumulatedBytes).toString(
      "utf8",
    );
    return { kind: "ok", parsed: JSON.parse(bodyString) as unknown };
  } catch {
    return { kind: "invalid_json" };
  }
}

type ParsedSendPayload =
  | { readonly kind: "ok"; readonly data: SendMessageRequest }
  | { readonly kind: "error"; readonly body: Record<string, unknown> };

async function parseSendPayload(request: Request): Promise<ParsedSendPayload> {
  const payloadResult = await readBoundedJsonPayload(
    request,
    MAX_HTTP_BODY_BYTES,
  );
  if (payloadResult.kind === "too_large") {
    return {
      kind: "error",
      body: { error: "Request payload exceeds maximum size" },
    };
  }
  if (payloadResult.kind === "invalid_json") {
    return {
      kind: "error",
      body: { error: "Request body must be valid JSON" },
    };
  }
  const parsedBody = SendMessageRequestSchema.safeParse(payloadResult.parsed);
  if (!parsedBody.success) {
    return {
      kind: "error",
      body: {
        error: "Invalid message request",
        issues: parsedBody.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    };
  }
  return { kind: "ok", data: parsedBody.data };
}

function authenticateRestClient(
  c: Context<ConsoleEnv>,
  deps: SendDependencies,
  operation: "send" | "receipt",
) {
  const authenticated = authenticateBearerClient(
    c.req.header("authorization"),
    deps.clients,
  );
  if (authenticated === null) {
    reportRejectedMachine({
      operation: "rest-auth",
      service: "mail",
      route: routePath(c),
    });
    return null;
  }
  deps.metrics?.apiRequestsTotal.inc({
    surface: "rest",
    operation,
    client_id: authenticated.clientId,
  });
  return authenticated;
}

/**
 * `POST /v1/messages` and `GET /v1/messages/:id` as REST, unchanged. The
 * typed client (`@shepherdjerred/mail/sender`) calls the tRPC procedures in
 * `api-router.ts`; these stay for the callers the README lists until their
 * request count is zero (serve both, move callers, then delete).
 */
function registerSubmissionRestRoutes(
  app: Hono<ConsoleEnv>,
  deps: SendDependencies,
): void {
  app.post("/v1/messages", async (c) => {
    const authenticated = authenticateRestClient(c, deps, "send");
    if (authenticated === null) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const parsed = await parseSendPayload(c.req.raw);
    if (parsed.kind === "error") {
      return c.json(parsed.body, 400);
    }
    const outcome = await submitMessage(deps, authenticated, parsed.data);
    if (outcome.kind === "refused") {
      return c.json({ error: outcome.error }, outcome.status);
    }
    return c.json(outcome.response, outcome.response.deduplicated ? 200 : 202);
  });

  app.get("/v1/messages/:id", async (c) => {
    const authenticated = authenticateRestClient(c, deps, "receipt");
    if (authenticated === null) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const receipt = await deps.store.getReceipt(
      authenticated.clientId,
      c.req.param("id"),
    );
    return receipt === null
      ? c.json({ error: "Message not found" }, 404)
      : c.json(receipt, 200);
  });

  app.all("*", (c) => c.json({ error: "Not found" }, 404));
}

/**
 * The `:7371` in-cluster submission listener on the shared server kit:
 * health, request logs, tracing, caller identity, the submission tRPC router
 * at `/trpc` and the REST submission routes. Its request histogram is
 * `mail_api_http_request_duration_seconds`, scraped from `:7370`.
 */
export function createApiServer(deps: HttpApiDependencies): ConsoleServer {
  return createConsoleServer({
    errorReporting: consoleErrorReportingFromEnv(),
    name: "mail-api",
    port: deps.port ?? 7371,
    ...(deps.hostname === undefined ? {} : { hostname: deps.hostname }),
    identity: [mailClientIdentity(deps.clients)],
    ...(deps.registry === undefined
      ? {}
      : { metrics: { registry: deps.registry } }),
    trpc: {
      router: apiRouter,
      createContext: (input) => ({ ...input, api: deps }),
    },
    routes: (app) => {
      registerSubmissionRestRoutes(app, deps);
    },
  });
}
