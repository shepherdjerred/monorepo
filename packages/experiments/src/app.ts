import {
  consoleErrorReportingFromEnv,
  createConsoleRegistry,
  createConsoleServer,
  IdentityRejectedError,
  machineToken,
  reportConsoleError,
  type ConsoleEnv,
  type ConsoleServer,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { Gauge } from "prom-client";
import type { z } from "zod";
import {
  AmendExperimentSchema,
  CreateExperimentSchema,
  DiscardExperimentSchema,
  EditExperimentSchema,
  EvidenceExperimentSchema,
  EXPERIMENTS_API_PATH,
  EXPERIMENTS_MAX_BODY_BYTES,
  EXPERIMENTS_REVIEW_SUMMARY_PATH,
  ExperimentListQuerySchema,
  ExperimentRefSchema,
  ExperimentRetention,
  HandoffExperimentSchema,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
} from "./contract.ts";
import { ExperimentFailure, pacificDate } from "./domain.ts";
import { ExperimentLifecycleSummary } from "./summary.ts";
import type { OperatorVerifier } from "./operator-identity.ts";
import { ServerIdentity } from "./server-identity.ts";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";
import {
  EXPERIMENTS_SCOPE,
  experimentsRouter,
  type ExperimentsTRPCContext,
} from "./trpc-router.ts";

/** The tRPC API sits beside the REST routes, under the same API path. */
export const EXPERIMENTS_TRPC_PATH = `${EXPERIMENTS_API_PATH}/trpc`;

type ApiContext = Context<ConsoleEnv>;
type AppOptions = {
  store: ExperimentStore;
  now?: () => Date;
  port?: number;
  hostname?: string;
  onShutdown?: () => Promise<void>;
} & NonNullable<ExperimentsTRPCContext["mentions"]>;

function errorResponse(
  c: ApiContext,
  status: 400 | 401 | 403 | 404 | 413 | 415 | 500 | 503,
  code: string,
  error: string,
) {
  return c.json({ error, code }, status);
}

class BadInput extends Error {
  constructor(
    readonly status: 400 | 415,
    message: string,
  ) {
    super(message);
  }
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const field = issue?.path.map(String).join(".");
  const message = issue?.message ?? "Invalid value";
  throw new BadInput(
    400,
    field === undefined || field === "" ? message : `${field}: ${message}`,
  );
}

function idOf(c: ApiContext) {
  return parse(ExperimentRefSchema, c.req.param("id"));
}

async function json<T extends z.ZodType>(
  c: ApiContext,
  schema: T,
): Promise<z.output<T>> {
  const mediaType = c.req
    .header("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    throw new BadInput(415, "Expected application/json");
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new BadInput(400, "Malformed JSON request");
  }
  return parse(schema, body);
}

const restNoStoreHeader: MiddlewareHandler<ConsoleEnv> = async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
};

const restBodyLimit = bodyLimit({
  maxSize: EXPERIMENTS_MAX_BODY_BYTES,
  onError: (c) =>
    c.json({ error: "Request is too large", code: "body_too_large" }, 413),
});

/**
 * The REST API under `/api/v1/experiments`, unchanged by the move to tRPC: it
 * stays until its callers have moved (README, REST callers). Identity is the
 * one the kit resolves for tRPC.
 */
function registerRestApi(
  app: Hono<ConsoleEnv>,
  { store, now = () => new Date() }: AppOptions,
): void {
  const actors = new WeakMap<ApiContext, string>();
  const restAuth: MiddlewareHandler<ConsoleEnv> = async (c, next) => {
    let actor: string;
    try {
      const identity = await c.var.identity();
      if (identity.kind === "viewer") {
        actor = identity.login;
      } else if (
        identity.kind === "machine" &&
        identity.scopes.includes(EXPERIMENTS_SCOPE)
      ) {
        actor = identity.id;
      } else {
        return errorResponse(
          c,
          401,
          "operator_authorization",
          "Authenticated operator required",
        );
      }
    } catch (error) {
      if (error instanceof IdentityRejectedError) {
        return errorResponse(
          c,
          error.status,
          error.status === 401 && c.req.header("authorization") !== undefined
            ? "invalid_credential"
            : "operator_authorization",
          error.message,
        );
      }
      throw error;
    }
    actors.set(c, actor);
    return next();
  };
  for (const path of [EXPERIMENTS_API_PATH, `${EXPERIMENTS_API_PATH}/*`])
    app.use(path, restNoStoreHeader, restAuth, restBodyLimit);

  function write(c: ApiContext, command: ExperimentWrite) {
    const at = now();
    return store.write(command, {
      actor: actors.get(c) ?? "",
      at: at.toISOString(),
      today: pacificDate(at),
    });
  }

  app.get(EXPERIMENTS_API_PATH, async (c) =>
    c.json({
      items: await store.list(
        parse(ExperimentListQuerySchema, c.req.query()),
        pacificDate(now()),
      ),
    }),
  );
  app.get(`${EXPERIMENTS_API_PATH}/:id`, async (c) => {
    const experiment = await store.find(idOf(c), pacificDate(now()));
    return experiment === null
      ? errorResponse(c, 404, "not_found", "Experiment not found")
      : c.json(experiment);
  });
  app.post(EXPERIMENTS_API_PATH, async (c) =>
    c.json(
      await write(c, {
        kind: "create",
        input: await json(c, CreateExperimentSchema),
      }),
      201,
    ),
  );
  app.post(`${EXPERIMENTS_API_PATH}/retention`, async (c) =>
    c.json(await store.prune(await json(c, ExperimentRetention.input), now())),
  );
  app.patch(`${EXPERIMENTS_API_PATH}/:id`, async (c) =>
    c.json(
      await write(c, {
        id: idOf(c),
        command: { kind: "edit", input: await json(c, EditExperimentSchema) },
      }),
    ),
  );
  function cmd<Schema extends z.ZodType>(
    kind: string,
    schema: Schema,
    make: (
      input: z.output<Schema>,
    ) => Extract<ExperimentWrite, { id: string }>["command"],
  ) {
    app.post(`${EXPERIMENTS_API_PATH}/:id/${kind}`, async (c) =>
      c.json(
        await write(c, { id: idOf(c), command: make(await json(c, schema)) }),
      ),
    );
  }
  cmd("start", StartExperimentSchema, (i) => ({ kind: "start", input: i }));
  cmd("discard", DiscardExperimentSchema, (i) => ({
    kind: "discard",
    input: i,
  }));
  cmd("amend", AmendExperimentSchema, (i) => ({ kind: "amend", input: i }));
  cmd("link", LinkExperimentSchema, (i) => ({ kind: "link", input: i }));
  cmd("evidence", EvidenceExperimentSchema, (i) => ({
    kind: "evidence",
    input: i,
  }));
  cmd("handoff", HandoffExperimentSchema, (i) => ({
    kind: "handoff",
    input: i,
  }));
  cmd("review", ReviewExperimentSchema, (i) => ({ kind: "review", input: i }));
  app.all(`${EXPERIMENTS_API_PATH}/*`, (c) =>
    errorResponse(c, 404, "not_found", "Route not found"),
  );
}

function createServer(
  name: string,
  defaultPort: number,
  options: AppOptions,
  extras: {
    identity: readonly IdentityScheme[];
    browserRoot?: string;
    routes?: (app: Hono<ConsoleEnv>) => void;
  },
): ConsoleServer {
  const { store, now = () => new Date() } = options;
  const registry = createConsoleRegistry(name);
  new Gauge({
    name: `${name}_up`,
    help: "Experiments process availability.",
    registers: [registry],
  }).set(1);
  new Gauge({
    name: `${name}_overdue`,
    help: "Running experiments at least a day past review.",
    registers: [registry],
    async collect() {
      const dayAgo = new Date(now().getTime() - 86_400_000);
      this.set(await store.countDue(pacificDate(dayAgo)));
    },
  });
  const server = createConsoleServer({
    name,
    errorReporting: consoleErrorReportingFromEnv(),
    port: options.port ?? defaultPort,
    ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
    identity: extras.identity,
    metrics: { registry },
    health: { ready: { database: () => store.ping() } },
    trpc: {
      router: experimentsRouter,
      endpoint: EXPERIMENTS_TRPC_PATH,
      maxBodyBytes: EXPERIMENTS_MAX_BODY_BYTES,
      createContext: (input) => ({ ...input, store, now, mentions: options }),
    },
    ...(extras.browserRoot === undefined
      ? {}
      : { staticDir: extras.browserRoot }),
    routes: (app) => {
      extras.routes?.(app);
      registerRestApi(app, options);
    },
    ...(options.onShutdown === undefined
      ? {}
      : { onShutdown: options.onShutdown }),
  });
  server.app.onError((error, c) => {
    if (error instanceof BadInput)
      return errorResponse(c, error.status, "invalid_input", error.message);
    if (error instanceof ExperimentFailure)
      return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof IdentityRejectedError)
      return c.json({ error: error.message }, error.status);
    if (error instanceof HTTPException) return error.getResponse();
    reportConsoleError(error, {
      service: name,
      method: c.req.method,
      route: routePath(c),
      requestId: c.var.requestId,
    });
    console.error(
      JSON.stringify({
        message: "experiments_request_failed",
        errorType: error.name,
      }),
    );
    return errorResponse(c, 500, "internal_error", "Experiment request failed");
  });
  return server;
}

/**
 * The tailnet listener: operators through the private ingress, toolkit through
 * its machine token, the browser build, `/readyz`, `/metrics`, the tRPC API at
 * `/api/v1/experiments/trpc` and the REST API beside it.
 */
export function createPublicExperimentServer(
  options: AppOptions & {
    machineToken: string;
    verifyOperator: OperatorVerifier;
    browserRoot?: string;
  },
): ConsoleServer {
  return createServer("experiments", 7407, options, {
    identity: [
      machineToken({
        credentials: [
          {
            id: "toolkit",
            token: options.machineToken,
            scopes: [EXPERIMENTS_SCOPE],
          },
        ],
      }),
      ServerIdentity.operator(options.verifyOperator),
    ],
    ...(options.browserRoot === undefined
      ? {}
      : { browserRoot: options.browserRoot }),
  });
}

/** Private Hub listener (service token + verified operator + due count). */
export function createInternalExperimentServer(
  options: AppOptions & { hubToken: string; operatorLogins: readonly string[] },
): ConsoleServer {
  const { store, now = () => new Date() } = options;
  return createServer("experiments_internal", 7408, options, {
    identity: [ServerIdentity.hub(options)],
    routes: (app) => {
      app.get(EXPERIMENTS_REVIEW_SUMMARY_PATH, async (c) => {
        c.header("Cache-Control", "no-store");
        const today = pacificDate(now());
        const running = await store.list({ view: "running" }, today);
        return c.json(
          ExperimentLifecycleSummary.summarizeRunningExperiments(
            running,
            today,
          ),
        );
      });
    },
  });
}
