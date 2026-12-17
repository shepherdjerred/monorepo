import { createHash, timingSafeEqual } from "node:crypto";
import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import type { z } from "zod";
import {
  CoreId,
  PriorityDeleteSchema,
  PriorityImportSchema,
  PriorityPutSchema,
  TerminalId,
} from "#shared/contract.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import type { BearerTokensConfig } from "#server/config.ts";

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_PRIORITY_BYTES = 4 * 1024;
const VERSION = 1;
const NO_STORE = { "Cache-Control": "no-store" } as const;

type PriorityScope = "hub" | "device";
const PRIORITY_SCOPES: readonly PriorityScope[] = ["hub", "device"];

export type PriorityRoutesOptions = {
  readonly repository: AgentsRepository;
  readonly tokens: BearerTokensConfig;
  readonly now: () => Date;
};

class BadRequestError extends Error {
  readonly status: 400 | 413;

  constructor(
    message: string,
    status: 400 | 413 = 400,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = status;
  }
}

function api(body: object, status = 200): Response {
  return Response.json(
    { version: VERSION, ...body },
    { status, headers: NO_STORE },
  );
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function buildScopeResolver(tokens: BearerTokensConfig) {
  const entries: readonly {
    readonly scope: PriorityScope;
    readonly hash: Buffer;
  }[] = PRIORITY_SCOPES.flatMap((scope) => {
    const token = tokens[scope];
    if (token === undefined) return [];
    if (!/^\S{1,512}$/u.test(token)) {
      throw new Error(`Invalid bearer token configured for ${scope}`);
    }
    return [{ scope, hash: digest(token) }];
  });

  return (request: Request): PriorityScope | undefined => {
    const token = /^Bearer (\S{1,512})$/iu.exec(
      request.headers.get("Authorization") ?? "",
    )?.[1];
    if (token === undefined) return undefined;
    const candidate = digest(token);
    for (const entry of entries) {
      if (timingSafeEqual(candidate, entry.hash)) return entry.scope;
    }
    return undefined;
  };
}

function unauthenticated(scope: PriorityScope | undefined): Response {
  if (scope !== undefined) {
    return api({ error: "Credential is not authorized for this action" }, 403);
  }
  return Response.json(
    { version: VERSION, error: "Bearer credential required" },
    {
      status: 401,
      headers: { ...NO_STORE, "WWW-Authenticate": 'Bearer realm="Agents"' },
    },
  );
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const stream = request.body;
  if (stream === null) {
    throw new BadRequestError("A JSON request body is required");
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let totalBytes = 0;
  let content = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      const bytes: unknown = part.value;
      if (!(bytes instanceof Uint8Array)) {
        throw new BadRequestError("Expected a byte stream");
      }
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new BadRequestError("Request body is too large", 413);
      }
      content += decoder.decode(bytes, { stream: true });
    }
    content += decoder.decode();
    return JSON.parse(content);
  } catch (error: unknown) {
    if (error instanceof BadRequestError) throw error;
    throw new BadRequestError("Request body is not valid JSON", 400, {
      cause: error,
    });
  } finally {
    reader.releaseLock();
  }
}

async function parseJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes: number,
): Promise<T> {
  const result = schema.safeParse(await readJson(request, maxBytes));
  if (!result.success) {
    throw new BadRequestError(
      "Request body does not match the priority schema",
    );
  }
  return result.data;
}

function withErrorHandling(
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      return await handler(request);
    } catch (error: unknown) {
      if (error instanceof BadRequestError) {
        return api({ error: error.message }, error.status);
      }
      throw error;
    }
  };
}

/**
 * Mounts Herdr terminal priority HTTP endpoints backed by `AgentsRepository`.
 */
export function mountPriorityRoutes(
  app: Hono<ConsoleEnv>,
  options: PriorityRoutesOptions,
): void {
  const { repository, now } = options;
  const resolveScope = buildScopeResolver(options.tokens);

  function requireScope(
    request: Request,
    allowed: readonly PriorityScope[],
  ): Response | null {
    const scope = resolveScope(request);
    return scope === undefined || !allowed.includes(scope)
      ? unauthenticated(scope)
      : null;
  }

  app.get("/v1/priorities", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["hub", "device"]);
      return (
        denied ?? api({ priorities: await repository.listHerdrPriorities() })
      );
    })(c.req.raw),
  );

  app.put("/v1/priorities/import", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["device"]);
      if (denied !== null) return denied;
      const input = await parseJson(
        request,
        PriorityImportSchema,
        MAX_IMPORT_BYTES,
      );
      return api({
        imported: await repository.importHerdrPriorities(input, now()),
      });
    })(c.req.raw),
  );

  app.on(
    ["GET", "PUT", "DELETE"],
    "/v1/priorities/:coreId/:terminalId",
    async (c) =>
      withErrorHandling(async (request) => {
        const method = request.method;
        const denied = requireScope(
          request,
          method === "GET" ? ["hub", "device"] : ["device"],
        );
        if (denied !== null) return denied;

        const core = CoreId.safeParse(c.req.param("coreId"));
        const terminal = TerminalId.safeParse(c.req.param("terminalId"));
        if (!core.success || !terminal.success) {
          throw new BadRequestError("Invalid Herdr terminal identity");
        }
        if (method === "GET") {
          return api({
            state: await repository.getHerdrPriority(core.data, terminal.data),
          });
        }
        const result =
          method === "PUT"
            ? await repository.putHerdrPriority(
                core.data,
                terminal.data,
                await parseJson(request, PriorityPutSchema, MAX_PRIORITY_BYTES),
                now(),
              )
            : await repository.deleteHerdrPriority(
                core.data,
                terminal.data,
                request.body === null
                  ? {}
                  : await parseJson(
                      request,
                      PriorityDeleteSchema,
                      MAX_PRIORITY_BYTES,
                    ),
                now(),
              );
        return api({ state: result.state }, result.applied ? 200 : 409);
      })(c.req.raw),
  );
}
