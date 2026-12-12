import { createHash, timingSafeEqual } from "node:crypto";
import {
  setRequestIdleTimeout,
  type ConsoleEnv,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import type { z } from "zod";
import {
  ArchiveStatusSchema,
  CoreId,
  MacBookPublicationSchema,
  PriorityDeleteSchema,
  PriorityImportSchema,
  PriorityPutSchema,
  TerminalId,
  type ArchiveStatus,
} from "#shared/contract.ts";
import { validatePublicationClock } from "#domain/brim.ts";
import type { AgentsArchive } from "#infrastructure/brim-archive.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import type { BearerTokensConfig } from "#server/config.ts";

const MAX_PUBLICATION_BYTES = 32 * 1024 * 1024;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_PRIORITY_BYTES = 4 * 1024;
const VERSION = 1;
const NO_STORE = { "Cache-Control": "no-store" } as const;

type BrimScope = "hub" | "device" | "macbook" | "scheduler";
const BRIM_SCOPES: readonly BrimScope[] = [
  "hub",
  "device",
  "macbook",
  "scheduler",
];

export type BrimRoutesOptions = {
  readonly repository: AgentsRepository;
  readonly archive: AgentsArchive;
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

function privateResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function buildScopeResolver(tokens: BearerTokensConfig) {
  const entries: readonly {
    readonly scope: BrimScope;
    readonly hash: Buffer;
  }[] = BRIM_SCOPES.flatMap((scope) => {
    const token = tokens[scope];
    if (token === undefined) return [];
    if (!/^\S{1,512}$/u.test(token)) {
      throw new Error(`Invalid Brim bearer token configured for ${scope}`);
    }
    return [{ scope, hash: digest(token) }];
  });

  return (request: Request): BrimScope | undefined => {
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

function unauthenticated(scope: BrimScope | undefined): Response {
  if (scope !== undefined) {
    return api({ error: "Credential is not authorized for this action" }, 403);
  }
  return Response.json(
    { version: VERSION, error: "Brim bearer credential required" },
    {
      status: 401,
      headers: { ...NO_STORE, "WWW-Authenticate": 'Bearer realm="Brim"' },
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
    throw new BadRequestError("Request body does not match the Brim contract");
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
 * Mounts 100%-compatible Brim HTTP endpoints onto the Hono app, backed by the
 * unified PostgreSQL/in-memory `AgentsRepository` and `AgentsArchive`.
 */
export function mountBrimRoutes(
  app: Hono<ConsoleEnv>,
  options: BrimRoutesOptions,
): void {
  const { repository, archive, now } = options;
  const resolveScope = buildScopeResolver(options.tokens);
  let runningSync: Promise<ArchiveStatus> | undefined;

  function syncArchive(): Promise<ArchiveStatus> {
    if (runningSync !== undefined) return runningSync;
    const refresh = archive.refresh();
    runningSync = refresh;
    return refresh;
  }

  function requireScope(
    request: Request,
    allowed: readonly BrimScope[],
  ): Response | null {
    const scope = resolveScope(request);
    return scope === undefined || !allowed.includes(scope)
      ? unauthenticated(scope)
      : null;
  }

  app.get("/v1/overview", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["hub"]);
      if (denied !== null) return denied;
      const url = new URL(request.url);
      const current = now();
      const includeHistory =
        url.searchParams.get("includeQuotaHistory") !== "false";
      const [collector, quotas, billing, quotaHistory] = await Promise.all([
        repository.getBrimCollector(),
        repository.getBrimQuotas(current),
        repository.getBrimBilling(current),
        includeHistory
          ? repository.getBrimQuotaHistory(current)
          : Promise.resolve([]),
      ]);
      const archiveStatus = ArchiveStatusSchema.parse(archive.status());
      return api({
        collector,
        quotas,
        billing,
        quotaHistory,
        archive: archiveStatus,
      });
    })(c.req.raw),
  );

  app.get("/v1/quotas", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["hub", "device"]);
      if (denied !== null) return denied;
      const current = now();
      const [collector, snapshots] = await Promise.all([
        repository.getBrimCollector(),
        repository.getBrimRankingSnapshots(current),
      ]);
      return api({
        collectedAt: collector.collectedAt,
        expiresAt: collector.expiresAt,
        snapshots,
      });
    })(c.req.raw),
  );

  app.put("/v1/publish/macbook", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["macbook"]);
      if (denied !== null) return denied;
      const publication = await parseJson(
        request,
        MacBookPublicationSchema,
        MAX_PUBLICATION_BYTES,
      );
      const current = now();
      const clockError = validatePublicationClock(publication, current);
      if (clockError !== null) {
        throw new BadRequestError(clockError);
      }
      await repository.publishMacBook(publication, current);
      return api({ collectedAt: publication.collectedAt });
    })(c.req.raw),
  );

  app.post("/internal/v1/sync", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["scheduler"]);
      if (denied !== null) return denied;
      // A cold mirror can take longer than Bun's HTTP idle timeout.
      setRequestIdleTimeout(c, 0);
      const refresh = syncArchive();
      try {
        return api({ archive: ArchiveStatusSchema.parse(await refresh) });
      } finally {
        if (runningSync === refresh) runningSync = undefined;
      }
    })(c.req.raw),
  );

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

  app.get("/v1/history/*", async (c) =>
    withErrorHandling(async (request) => {
      const denied = requireScope(request, ["hub"]);
      if (denied !== null) return denied;
      const url = new URL(request.url);
      url.pathname = url.pathname.replace("/v1/history/", "/v1/");
      const response = await archive.readHistoryHttp(
        new Request(url.href, { signal: request.signal }),
      );
      return response === null
        ? api({ error: "Not found" }, 404)
        : privateResponse(response);
    })(c.req.raw),
  );
}
