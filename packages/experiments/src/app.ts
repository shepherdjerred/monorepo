import { createHash, timingSafeEqual } from "node:crypto";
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
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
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
  EXPERIMENTS_OPERATOR_HEADER,
  EXPERIMENTS_REVIEW_SUMMARY_PATH,
  ExperimentListQuerySchema,
  ExperimentRefSchema,
  ExperimentRetention,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
} from "./contract.ts";
import { ExperimentFailure, pacificDate } from "./domain.ts";
import type { OperatorVerifier } from "./operator-identity.ts";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";
import { EXPERIMENTS_SCOPE, experimentsRouter } from "./trpc-router.ts";

/** The tRPC API sits beside the REST routes, under the same API path. */
export const EXPERIMENTS_TRPC_PATH = `${EXPERIMENTS_API_PATH}/trpc`;

type RestEnv = {
  Bindings: ConsoleEnv["Bindings"];
  Variables: ConsoleEnv["Variables"] & { actor: string };
};
type ApiContext = Context<RestEnv>;
type AppOptions = {
  store: ExperimentStore;
  now?: () => Date;
  /** @default 7407 for the public listener, 7408 for the internal one */
  port?: number;
  hostname?: string;
  onShutdown?: () => Promise<void>;
};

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

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function bearerMatches(header: string | null, token: string): boolean {
  return (
    header?.startsWith("Bearer ") === true &&
    timingSafeEqual(digest(header.slice(7)), digest(token))
  );
}

/** A tailnet operator, verified through the private ingress proxy. */
function operatorIdentity(verifyOperator: OperatorVerifier): IdentityScheme {
  return async ({ request, peerAddress }) => {
    const operator = await verifyOperator(request, peerAddress);
    if ("status" in operator) {
      throw new IdentityRejectedError(operator.status, operator.error, {
        reported: operator.status === 503,
      });
    }
    return { kind: "viewer", login: operator.login, displayName: null };
  };
}

/**
 * Hub's service credential plus the operator Hub verified, named in the
 * operator header. The request is refused unless both hold.
 */
function hubIdentity(options: {
  hubToken: string;
  operatorLogins: readonly string[];
}): IdentityScheme {
  return ({ request }) => {
    if (!bearerMatches(request.headers.get("authorization"), options.hubToken))
      return Promise.reject(
        new IdentityRejectedError(401, "Invalid Hub service credential"),
      );
    const login = request.headers.get(EXPERIMENTS_OPERATOR_HEADER);
    if (login === null || !options.operatorLogins.includes(login))
      return Promise.reject(
        new IdentityRejectedError(403, "Verified operator required"),
      );
    return Promise.resolve({ kind: "viewer", login, displayName: null });
  };
}

/**
 * The REST API under `/api/v1/experiments`, unchanged by the move to tRPC: it
 * stays until its callers have moved (README, REST callers). Identity is the
 * one the kit resolves for tRPC.
 */
function createRestApi({ store, now = () => new Date() }: AppOptions) {
  const api = new Hono<RestEnv>();
  api.onError((error, c) => {
    if (error instanceof BadInput)
      return errorResponse(c, error.status, "invalid_input", error.message);
    if (error instanceof ExperimentFailure)
      return c.json({ error: error.message, code: error.code }, error.status);
    reportConsoleError(error, {
      service: "experiments",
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
  api.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  api.use("*", async (c, next) => {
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
    c.set("actor", actor);
    return next();
  });
  api.use(
    "*",
    bodyLimit({
      maxSize: EXPERIMENTS_MAX_BODY_BYTES,
      onError: (c) =>
        c.json({ error: "Request is too large", code: "body_too_large" }, 413),
    }),
  );

  function write(c: ApiContext, command: ExperimentWrite) {
    const at = now();
    return store.write(command, {
      actor: c.get("actor"),
      at: at.toISOString(),
      today: pacificDate(at),
    });
  }

  api.get("/", async (c) =>
    c.json({
      items: await store.list(
        parse(ExperimentListQuerySchema, c.req.query()),
        pacificDate(now()),
      ),
    }),
  );
  api.get("/:id", async (c) => {
    const experiment = await store.find(idOf(c), pacificDate(now()));
    return experiment === null
      ? errorResponse(c, 404, "not_found", "Experiment not found")
      : c.json(experiment);
  });
  api.post("/", async (c) =>
    c.json(
      await write(c, {
        kind: "create",
        input: await json(c, CreateExperimentSchema),
      }),
      201,
    ),
  );
  api.post("/retention", async (c) =>
    c.json(await store.prune(await json(c, ExperimentRetention.input), now())),
  );
  api.patch("/:id", async (c) =>
    c.json(
      await write(c, {
        id: idOf(c),
        command: { kind: "edit", input: await json(c, EditExperimentSchema) },
      }),
    ),
  );
  function postCommand<Schema extends z.ZodType>(
    kind: string,
    schema: Schema,
    make: (
      input: z.output<Schema>,
    ) => Extract<ExperimentWrite, { id: string }>["command"],
  ) {
    api.post(`/:id/${kind}`, async (c) =>
      c.json(
        await write(c, { id: idOf(c), command: make(await json(c, schema)) }),
      ),
    );
  }
  postCommand("start", StartExperimentSchema, (input) => ({
    kind: "start",
    input,
  }));
  postCommand("discard", DiscardExperimentSchema, (input) => ({
    kind: "discard",
    input,
  }));
  postCommand("amend", AmendExperimentSchema, (input) => ({
    kind: "amend",
    input,
  }));
  postCommand("link", LinkExperimentSchema, (input) => ({
    kind: "link",
    input,
  }));
  postCommand("evidence", EvidenceExperimentSchema, (input) => ({
    kind: "evidence",
    input,
  }));
  postCommand("review", ReviewExperimentSchema, (input) => ({
    kind: "review",
    input,
  }));
  api.all("*", (c) => errorResponse(c, 404, "not_found", "Route not found"));
  return api;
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
  return createConsoleServer({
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
      createContext: (input) => ({ ...input, store, now }),
    },
    ...(extras.browserRoot === undefined
      ? {}
      : { staticDir: extras.browserRoot }),
    routes: (app) => {
      extras.routes?.(app);
      app.route(EXPERIMENTS_API_PATH, createRestApi(options));
    },
    ...(options.onShutdown === undefined
      ? {}
      : { onShutdown: options.onShutdown }),
  });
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
      operatorIdentity(options.verifyOperator),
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
    identity: [hubIdentity(options)],
    routes: (app) => {
      app.get(EXPERIMENTS_REVIEW_SUMMARY_PATH, async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json({ dueCount: await store.countDue(pacificDate(now())) });
      });
    },
  });
}
