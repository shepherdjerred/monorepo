import { z } from "zod";

export const SERVICE_SCAFFOLD_KINDS = [
  "module",
  "console",
  "web",
  "worker",
] as const;
export type ServiceScaffoldKind = (typeof SERVICE_SCAFFOLD_KINDS)[number];

export const SERVICE_SCAFFOLD_RUNTIMES = ["bun", "rust"] as const;
export type ServiceScaffoldRuntime = (typeof SERVICE_SCAFFOLD_RUNTIMES)[number];

export const SERVICE_SCAFFOLD_DATABASES = ["postgres", "none"] as const;
export type ServiceScaffoldDatabase =
  (typeof SERVICE_SCAFFOLD_DATABASES)[number];

export const SERVICE_SCAFFOLD_VISIBILITIES = ["private", "public"] as const;
export type ServiceScaffoldVisibility =
  (typeof SERVICE_SCAFFOLD_VISIBILITIES)[number];

export const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/u;
export const TAILNET_HOST_PATTERN = /^[a-z][a-z0-9-]*$/u;
export const MIN_SERVICE_PORT = 1024;
/** In-image smoke runs bind `port + 10_000`, which must stay a valid TCP port. */
export const MAX_SERVICE_PORT = 55_535;
export const SMOKE_PORT_OFFSET = 10_000;
export const TAILNET_DOMAIN = "tailnet-1a49.ts.net";

/** Shared `node:util` `parseArgs` option definitions for service scaffolding CLIs. */
export const SERVICE_SCAFFOLD_CLI_OPTIONS = {
  kind: { type: "string" },
  name: { type: "string" },
  runtime: { type: "string" },
  port: { type: "string" },
  host: { type: "string" },
  title: { type: "string" },
  database: { type: "string" },
  visibility: { type: "string" },
  console: { type: "boolean" },
  flags: { type: "boolean" },
  "no-flags": { type: "boolean" },
  errors: { type: "boolean" },
  "no-errors": { type: "boolean" },
  otel: { type: "boolean" },
  "no-otel": { type: "boolean" },
  "dry-run": { type: "boolean" },
  json: { type: "boolean" },
} as const;

export const ServiceScaffoldKindSchema = z.enum(SERVICE_SCAFFOLD_KINDS);
export const ServiceScaffoldRuntimeSchema = z.enum(SERVICE_SCAFFOLD_RUNTIMES);
export const ServiceScaffoldDatabaseSchema = z.enum(SERVICE_SCAFFOLD_DATABASES);
export const ServiceScaffoldVisibilitySchema = z.enum(
  SERVICE_SCAFFOLD_VISIBILITIES,
);

/** Sentence-case display title derived from a kebab-case service name. */
export function defaultServiceTitle(name: string): string {
  const words = name.replaceAll("-", " ");
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
}

/** `storm-brain` as `StormBrain`. */
export function servicePascalCase(name: string): string {
  return name
    .split("-")
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join("");
}

/** `storm-brain` as `stormBrain`. */
export function serviceCamelCase(name: string): string {
  const pascal = servicePascalCase(name);
  return `${pascal.slice(0, 1).toLowerCase()}${pascal.slice(1)}`;
}

/** `storm-brain` as `STORM_BRAIN_ACTIVE`. */
export function serviceActivationConstant(name: string): string {
  return `${name.replaceAll("-", "_").toUpperCase()}_ACTIVE`;
}

/** `storm-brain` as `STORM_BRAIN_ENDPOINT`. */
export function serviceEndpointConstant(name: string): string {
  return `${name.replaceAll("-", "_").toUpperCase()}_ENDPOINT`;
}

/** In-image smoke port (`port + 10_000`). */
export function serviceSmokePort(port: number): number {
  return port + SMOKE_PORT_OFFSET;
}

const BaseServiceScaffoldInputSchema = z.object({
  kind: ServiceScaffoldKindSchema,
  runtime: ServiceScaffoldRuntimeSchema.optional(),
  name: z
    .string()
    .trim()
    .regex(
      SERVICE_NAME_PATTERN,
      "Name must be kebab-case starting with a lowercase letter (a-z, 0-9, -).",
    ),
  title: z.string().trim().min(1).max(80).optional(),
  port: z
    .number()
    .int()
    .min(
      MIN_SERVICE_PORT,
      `Port must be an integer between ${String(MIN_SERVICE_PORT)} and ${String(MAX_SERVICE_PORT)}.`,
    )
    .max(
      MAX_SERVICE_PORT,
      `Port must be an integer between ${String(MIN_SERVICE_PORT)} and ${String(MAX_SERVICE_PORT)}.`,
    )
    .optional(),
  host: z
    .string()
    .trim()
    .regex(
      TAILNET_HOST_PATTERN,
      "Host must be a lowercase tailnet hostname label (a-z, 0-9, -).",
    )
    .optional(),
  database: ServiceScaffoldDatabaseSchema.optional(),
  flags: z.boolean().optional(),
  errors: z.boolean().optional(),
  otel: z.boolean().optional(),
  visibility: ServiceScaffoldVisibilitySchema.optional(),
});

export type ServiceScaffoldInput = z.input<
  typeof BaseServiceScaffoldInputSchema
>;

export type ResolvedServiceScaffoldSpec = {
  readonly kind: ServiceScaffoldKind;
  readonly runtime: ServiceScaffoldRuntime;
  readonly name: string;
  readonly title: string;
  readonly port: number | undefined;
  readonly smokePort: number | undefined;
  readonly host: string | undefined;
  readonly database: ServiceScaffoldDatabase;
  readonly flags: boolean;
  readonly errors: boolean;
  readonly otel: boolean;
  readonly visibility: ServiceScaffoldVisibility;
};

type ParsedInput = z.output<typeof BaseServiceScaffoldInputSchema>;

function addIssue(ctx: z.RefinementCtx, field: string, message: string): void {
  ctx.addIssue({ code: "custom", path: [field], message });
}

function validateModuleInput(
  input: ParsedInput,
  runtime: ServiceScaffoldRuntime,
  ctx: z.RefinementCtx,
): void {
  if (runtime !== "bun") {
    addIssue(
      ctx,
      "runtime",
      "Hub modules run inside alert-dashboard and require runtime bun.",
    );
  }
  if (input.port !== undefined) {
    addIssue(
      ctx,
      "port",
      "Hub modules share Hub's HTTP port and must not specify a port.",
    );
  }
  if (input.host !== undefined) {
    addIssue(
      ctx,
      "host",
      "Hub modules mount under hub.tailnet-1a49.ts.net and must not specify a host.",
    );
  }
  if (input.database === "postgres") {
    addIssue(
      ctx,
      "database",
      "Hub modules do not provision a standalone PostgreSQL cluster; choose none.",
    );
  }
}

function validateConsoleDatabase(
  input: ParsedInput,
  runtime: ServiceScaffoldRuntime,
  ctx: z.RefinementCtx,
): void {
  if (input.kind !== "console") return;
  if (runtime === "bun" && input.database === "none") {
    addIssue(
      ctx,
      "database",
      "Bun consoles require PostgreSQL + Prisma to satisfy check-console-stack.",
    );
  }
  if (runtime === "rust" && input.database === "postgres") {
    addIssue(
      ctx,
      "database",
      "Rust consoles use the rust-client stack (no Prisma); choose database none.",
    );
  }
}

function validateHostedInput(
  input: ParsedInput,
  runtime: ServiceScaffoldRuntime,
  ctx: z.RefinementCtx,
): void {
  if (input.port === undefined) {
    addIssue(
      ctx,
      "port",
      `Port is required for hosted ${input.kind} services (${String(MIN_SERVICE_PORT)}-${String(MAX_SERVICE_PORT)}).`,
    );
  }
  const needsHost = input.kind === "web" || input.kind === "console";
  if (needsHost && input.host === undefined) {
    addIssue(
      ctx,
      "host",
      `Tailnet host is required for ${input.kind} services.`,
    );
  }
  if (input.kind === "worker" && input.host !== undefined) {
    addIssue(
      ctx,
      "host",
      "Worker services have no ingress and must not specify a tailnet host.",
    );
  }
  validateConsoleDatabase(input, runtime, ctx);
}

/**
 * Validates and resolves all cross-field defaults for a service scaffold spec.
 * Pure, zero-IO schema shared by `new-service.ts`, `toolkit service new`, and
 * Hub's `/services/new` form.
 */
export const ServiceScaffoldSpecSchema: z.ZodType<
  ResolvedServiceScaffoldSpec,
  ServiceScaffoldInput
> = BaseServiceScaffoldInputSchema.superRefine((input, ctx) => {
  const runtime = input.runtime ?? "bun";
  if (input.kind === "module") {
    validateModuleInput(input, runtime, ctx);
    return;
  }
  validateHostedInput(input, runtime, ctx);
}).transform((input): ResolvedServiceScaffoldSpec => {
  const isModule = input.kind === "module";
  const runtime: ServiceScaffoldRuntime = isModule
    ? "bun"
    : (input.runtime ?? "bun");
  const defaultDatabase: ServiceScaffoldDatabase =
    runtime === "bun" && input.kind === "console" ? "postgres" : "none";
  const database: ServiceScaffoldDatabase = isModule
    ? "none"
    : (input.database ?? defaultDatabase);
  const port = isModule ? undefined : input.port;
  const hasHost = input.kind === "web" || input.kind === "console";
  return {
    kind: input.kind,
    runtime,
    name: input.name,
    title: input.title ?? defaultServiceTitle(input.name),
    port,
    smokePort: port === undefined ? undefined : serviceSmokePort(port),
    host: hasHost ? input.host : undefined,
    database,
    flags: isModule ? false : (input.flags ?? true),
    errors: isModule ? false : (input.errors ?? true),
    otel: isModule ? false : (input.otel ?? true),
    visibility: input.visibility ?? "private",
  };
});

export function resolveServiceScaffoldSpec(
  input: ServiceScaffoldInput,
): ResolvedServiceScaffoldSpec {
  return ServiceScaffoldSpecSchema.parse(input);
}

function shellQuoteIfNeeded(value: string): string {
  return /^[\w.:/@-]+$/u.test(value)
    ? value
    : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function hostedFeatureArgs(spec: ResolvedServiceScaffoldSpec): string[] {
  if (spec.kind === "module") return [];
  const args: string[] = [];
  const defaultDb: ServiceScaffoldDatabase =
    spec.runtime === "bun" && spec.kind === "console" ? "postgres" : "none";
  if (spec.database !== defaultDb) args.push("--database", spec.database);
  if (!spec.flags) args.push("--no-flags");
  if (!spec.errors) args.push("--no-errors");
  if (!spec.otel) args.push("--no-otel");
  if (spec.visibility !== "private") args.push("--visibility", spec.visibility);
  return args;
}

/** Deterministic `toolkit service new ...` command reproducing `spec`. */
export function formatToolkitNewCommand(
  spec: ResolvedServiceScaffoldSpec,
): string {
  const args: string[] = [
    "toolkit",
    "service",
    "new",
    "--kind",
    spec.kind,
    "--name",
    spec.name,
  ];
  if (spec.runtime !== "bun") args.push("--runtime", spec.runtime);
  if (spec.port !== undefined) args.push("--port", String(spec.port));
  if (spec.host !== undefined) args.push("--host", spec.host);
  if (spec.title !== defaultServiceTitle(spec.name)) {
    args.push("--title", shellQuoteIfNeeded(spec.title));
  }
  args.push(...hostedFeatureArgs(spec));
  return args.join(" ");
}

/** Deterministic `toolkit service activate <name>` command, or null for Hub modules. */
export function formatToolkitActivateCommand(
  spec: Pick<ResolvedServiceScaffoldSpec, "kind" | "name">,
): string | null {
  return spec.kind === "module"
    ? null
    : `toolkit service activate ${spec.name}`;
}
