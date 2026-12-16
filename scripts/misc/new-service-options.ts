import { parseArgs } from "node:util";
import {
  SERVICE_SCAFFOLD_CLI_OPTIONS,
  ServiceScaffoldDatabaseSchema,
  ServiceScaffoldKindSchema,
  ServiceScaffoldRuntimeSchema,
  ServiceScaffoldSpecSchema,
  ServiceScaffoldVisibilitySchema,
  type ResolvedServiceScaffoldSpec,
  type ServiceScaffoldInput,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { validatePackageName } from "./migration-core.ts";

export type CliCommand =
  | {
      readonly action: "new";
      readonly options: ResolvedServiceScaffoldSpec;
      readonly dryRun: boolean;
      readonly json: boolean;
    }
  | {
      readonly action: "activate";
      readonly name: string;
      readonly dryRun: boolean;
      readonly json: boolean;
    };

export const USAGE = [
  "Usage:",
  "  bun scripts/misc/new-service.ts --name <kebab-name> --kind module|console|web|worker [--runtime bun|rust] [--port <port>] [--host <tailnet-host>] [--title <title>] [--database postgres|none] [--no-flags] [--no-errors] [--no-otel] [--visibility private|public] [--dry-run] [--json]",
  "  bun scripts/misc/new-service.ts --activate <kebab-name> [--dry-run] [--json]",
].join("\n");

function usage(problem: string): Error {
  return new Error(`${problem}\n${USAGE}`);
}

function parsePortValue(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw usage("--port must be an integer from 1024 to 55535");
  }
  return parsed;
}

function parseBooleanPair(
  positive: boolean | undefined,
  negative: boolean | undefined,
  name: string,
): boolean | undefined {
  if (positive === true && negative === true) {
    throw usage(`Cannot pass both --${name} and --no-${name}`);
  }
  if (positive === true) return true;
  if (negative === true) return false;
  return undefined;
}

type ParsedFlagValues = {
  readonly activate?: string;
  readonly name?: string;
  readonly kind?: string;
  readonly runtime?: string;
  readonly port?: string;
  readonly host?: string;
  readonly title?: string;
  readonly database?: string;
  readonly visibility?: string;
  readonly console?: boolean;
  readonly flags?: boolean;
  readonly "no-flags"?: boolean;
  readonly errors?: boolean;
  readonly "no-errors"?: boolean;
  readonly otel?: boolean;
  readonly "no-otel"?: boolean;
  readonly "dry-run"?: boolean;
  readonly json?: boolean;
};

function resolveRequestedKind(values: ParsedFlagValues) {
  if (
    values.console === true &&
    values.kind !== undefined &&
    values.kind !== "web" &&
    values.kind !== "console"
  ) {
    throw usage(
      "--console applies to a web service; a worker or module has no standalone console",
    );
  }
  const rawKind =
    values.console === true &&
    (values.kind === undefined || values.kind === "web")
      ? "console"
      : values.kind;
  const parsed = ServiceScaffoldKindSchema.safeParse(rawKind);
  if (!parsed.success) {
    throw usage("--kind must be module, console, web, or worker");
  }
  return parsed.data;
}

function buildScaffoldInput(
  name: string,
  values: ParsedFlagValues,
): ServiceScaffoldInput {
  const flags = parseBooleanPair(values.flags, values["no-flags"], "flags");
  const errors = parseBooleanPair(values.errors, values["no-errors"], "errors");
  const otel = parseBooleanPair(values.otel, values["no-otel"], "otel");
  return {
    name,
    kind: resolveRequestedKind(values),
    ...(values.runtime === undefined
      ? {}
      : { runtime: ServiceScaffoldRuntimeSchema.parse(values.runtime) }),
    ...(values.port === undefined ? {} : { port: parsePortValue(values.port) }),
    ...(values.host === undefined ? {} : { host: values.host }),
    ...(values.title === undefined ? {} : { title: values.title }),
    ...(values.database === undefined
      ? {}
      : { database: ServiceScaffoldDatabaseSchema.parse(values.database) }),
    ...(values.visibility === undefined
      ? {}
      : {
          visibility: ServiceScaffoldVisibilitySchema.parse(values.visibility),
        }),
    ...(flags === undefined ? {} : { flags }),
    ...(errors === undefined ? {} : { errors }),
    ...(otel === undefined ? {} : { otel }),
  };
}

function normalizeArgv(argv: readonly string[]): string[] {
  if (argv[0] === "activate") return ["--activate", ...argv.slice(1)];
  if (argv[0] === "new") return argv.slice(1);
  return [...argv];
}

export function parseCliCommand(argv: readonly string[]): CliCommand {
  const { values, positionals } = parseArgs({
    args: normalizeArgv(argv),
    allowPositionals: true,
    options: {
      activate: { type: "string" },
      ...SERVICE_SCAFFOLD_CLI_OPTIONS,
    },
    strict: true,
  });

  if (positionals.length > 0) {
    throw usage(`Unexpected positional arguments: ${positionals.join(" ")}`);
  }

  const dryRun = values["dry-run"] === true;
  const json = values.json === true;

  if (values.activate !== undefined) {
    return {
      action: "activate",
      name: validatePackageName(values.activate),
      dryRun,
      json,
    };
  }

  if (values.name === undefined) throw usage("--name is required");
  const parsed = ServiceScaffoldSpecSchema.safeParse(
    buildScaffoldInput(validatePackageName(values.name), values),
  );
  if (!parsed.success) {
    throw usage(
      parsed.error.issues[0]?.message ?? "Invalid service specification",
    );
  }
  return { action: "new", options: parsed.data, dryRun, json };
}

export function parseServiceOptions(
  argv: readonly string[],
): ResolvedServiceScaffoldSpec {
  const command = parseCliCommand(argv);
  if (command.action !== "new") {
    throw usage("Expected service creation flags, not --activate");
  }
  return command.options;
}
