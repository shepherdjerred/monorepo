import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  defaultCollisionContext,
  type ScaffoldCollisionContext,
} from "@shepherdjerred/ops-model/service-scaffold/collisions.ts";
import {
  buildScaffoldPlan,
  type ServiceScaffoldPlan,
} from "@shepherdjerred/ops-model/service-scaffold/index.ts";
import {
  SERVICE_NAME_PATTERN,
  SERVICE_SCAFFOLD_CLI_OPTIONS,
  ServiceScaffoldDatabaseSchema,
  ServiceScaffoldKindSchema,
  ServiceScaffoldRuntimeSchema,
  ServiceScaffoldSpecSchema,
  ServiceScaffoldVisibilitySchema,
  type ServiceScaffoldInput,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { repoRoot } from "#lib/deployed/git.ts";

export const SERVICE_HELP = `
toolkit service - scaffold and activate first-party services and Hub modules

Usage:
  toolkit service new --kind <module|console|web|worker> --name <kebab-name> [options]
  toolkit service activate <kebab-name> [--dry-run] [--json]

Options for \`new\`:
  --kind <kind>           module | console | web | worker
  --name <name>           kebab-case package / service / module name
  --runtime <runtime>     bun (default) | rust (web, worker, console)
  --port <port>           listening port (1024-55535; smoke port is port + 10000)
  --host <host>           tailnet hostname label (required for console & web)
  --title <title>         human-readable display title
  --database <db>         postgres | none (defaults to postgres for bun console, else none)
  --visibility <vis>      private (default) | public
  --no-flags              omit feature-flags wiring (hosted services)
  --no-errors             omit first-party Errors wiring (hosted services)
  --no-otel               omit OpenTelemetry wiring (hosted services)
  --dry-run               preview files, defaults, collisions, and prerequisites without writing
  --json                  emit machine-readable JSON output
`.trim();

function parseOptionalPort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new TypeError("--port must be an integer between 1024 and 55535");
  }
  return parsed;
}

function parseBoolFlag(
  pos: boolean | undefined,
  neg: boolean | undefined,
  flag: string,
): boolean | undefined {
  if (pos === true && neg === true) {
    throw new Error(`Cannot specify both --${flag} and --no-${flag}`);
  }
  if (pos === true) return true;
  if (neg === true) return false;
  return undefined;
}

function parseOptionalSchema<T>(
  schema: z.ZodType<T>,
  value: string | undefined,
): T | undefined {
  return value === undefined ? undefined : schema.parse(value);
}

/** Parses `toolkit service new` flags into a normalized spec + preview flags. */
export function parseServiceNewArgs(args: readonly string[]): {
  readonly input: ServiceScaffoldInput;
  readonly dryRun: boolean;
  readonly json: boolean;
} {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: SERVICE_SCAFFOLD_CLI_OPTIONS,
    strict: true,
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments: ${positionals.join(" ")}`,
    );
  }
  if (values.name === undefined) {
    throw new Error("--name is required");
  }
  const rawKind =
    values.console === true &&
    (values.kind === undefined || values.kind === "web")
      ? "console"
      : values.kind;

  const input: ServiceScaffoldInput = {
    kind: ServiceScaffoldKindSchema.parse(rawKind),
    name: values.name,
    runtime: parseOptionalSchema(ServiceScaffoldRuntimeSchema, values.runtime),
    port: parseOptionalPort(values.port),
    host: values.host,
    title: values.title,
    database: parseOptionalSchema(
      ServiceScaffoldDatabaseSchema,
      values.database,
    ),
    visibility: parseOptionalSchema(
      ServiceScaffoldVisibilitySchema,
      values.visibility,
    ),
    flags: parseBoolFlag(values.flags, values["no-flags"], "flags"),
    errors: parseBoolFlag(values.errors, values["no-errors"], "errors"),
    otel: parseBoolFlag(values.otel, values["no-otel"], "otel"),
  };

  ServiceScaffoldSpecSchema.parse(input);
  return {
    input,
    dryRun: values["dry-run"] === true,
    json: values.json === true,
  };
}

async function loadRepoCollisionContext(
  root: string | null | undefined,
): Promise<ScaffoldCollisionContext> {
  const base = defaultCollisionContext();
  if (root === undefined || root === null) return base;

  const tailnetHosts = new Set(base.tailnetHosts);
  const modelFile = Bun.file(
    path.join(root, "packages/homelab/src/platform-model.json"),
  );
  if (await modelFile.exists()) {
    const parsed = z
      .looseObject({
        tailnetServices: z
          .array(z.looseObject({ host: z.string() }))
          .optional(),
      })
      .parse(await modelFile.json());
    for (const svc of parsed.tailnetServices ?? []) tailnetHosts.add(svc.host);
  }

  let pendingPrivateImages = [...base.pendingPrivateImages];
  const exemptionsFile = Bun.file(
    path.join(root, "scripts/checks/service-registration-exemptions.json"),
  );
  if (await exemptionsFile.exists()) {
    const parsed = z
      .looseObject({
        pendingPrivateImages: z.record(z.string(), z.string()).optional(),
      })
      .parse(await exemptionsFile.json());
    pendingPrivateImages = Object.keys(parsed.pendingPrivateImages ?? {});
  }

  const imageNames = new Set(base.imageNames);
  const registryFile = Bun.file(
    path.join(root, "packages/version-catalog/src/image-registry.json"),
  );
  if (await registryFile.exists()) {
    const parsed = z
      .looseObject({
        images: z.array(z.looseObject({ name: z.string() })).optional(),
      })
      .parse(await registryFile.json());
    for (const img of parsed.images ?? []) imageNames.add(img.name);
  }

  return {
    ...base,
    imageNames: [...imageNames].toSorted(),
    pendingPrivateImages: pendingPrivateImages.toSorted(),
    tailnetHosts: [...tailnetHosts].toSorted(),
  };
}

export function formatDryRunPlan(plan: ServiceScaffoldPlan): string {
  const lines: string[] = [
    `Scaffold plan: ${plan.spec.name} (${plan.spec.kind}, ${plan.spec.runtime})`,
    `Command: ${plan.command}`,
  ];
  if (plan.activateCommand !== null) {
    lines.push(`Activate later: ${plan.activateCommand}`);
  }
  if (plan.collisions.length === 0) {
    lines.push("Collisions: none");
  } else {
    lines.push("Collisions:");
    for (const collision of plan.collisions) {
      lines.push(`  [${collision.severity}] ${collision.message}`);
    }
  }
  lines.push("Prerequisites:");
  for (const prereq of plan.prerequisites) {
    lines.push(`  [${prereq.status}] ${prereq.title} — ${prereq.detail}`);
  }
  lines.push(`Files to create (${String(plan.filesToCreate.length)}):`);
  for (const file of plan.filesToCreate) {
    lines.push(`  + ${file.path}  (${file.purpose})`);
  }
  lines.push(`Files to patch (${String(plan.filesToPatch.length)}):`);
  for (const file of plan.filesToPatch) {
    lines.push(`  ~ ${file.path}  (${file.purpose})`);
  }
  return lines.join("\n");
}

async function delegateToScaffolder(
  root: string,
  scriptArgs: readonly string[],
): Promise<number> {
  const scriptPath = path.join(root, "scripts/misc/new-service.ts");
  const child = Bun.spawn(["bun", scriptPath, ...scriptArgs], {
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return child.exited;
}

async function requireRepoRoot(commandName: string): Promise<string> {
  const root = await repoRoot();
  if (root === null) {
    throw new Error(
      `Could not locate monorepo root. Run \`toolkit service ${commandName}\` inside a monorepo worktree.`,
    );
  }
  return root;
}

async function handleServiceNew(args: readonly string[]): Promise<void> {
  const parsed = parseServiceNewArgs(args);
  if (parsed.dryRun) {
    const context = await loadRepoCollisionContext(await repoRoot());
    const plan = buildScaffoldPlan(parsed.input, context);
    console.log(
      parsed.json ? JSON.stringify(plan, undefined, 2) : formatDryRunPlan(plan),
    );
    if (plan.collisions.some((collision) => collision.severity === "error")) {
      process.exitCode = 1;
    }
    return;
  }
  const root = await requireRepoRoot("new");
  process.exitCode = await delegateToScaffolder(root, args);
}

async function handleServiceActivate(args: readonly string[]): Promise<void> {
  const name = args.find((arg) => !arg.startsWith("-"));
  if (name === undefined || !SERVICE_NAME_PATTERN.test(name)) {
    throw new Error(
      "Usage: toolkit service activate <kebab-name> [--dry-run] [--json]",
    );
  }
  const rest = args.filter((arg) => arg !== name);
  const root = await requireRepoRoot("activate");
  process.exitCode = await delegateToScaffolder(root, [
    "--activate",
    name,
    ...rest,
  ]);
}

function isHelpRequest(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

export async function handleServiceCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (subcommand === undefined || isHelpRequest(subcommand, args)) {
    console.log(SERVICE_HELP);
    return;
  }
  if (subcommand === "new") {
    await handleServiceNew(args);
    return;
  }
  if (subcommand === "activate") {
    await handleServiceActivate(args);
    return;
  }
  throw new Error(
    `Unknown service subcommand: ${subcommand}\n\n${SERVICE_HELP}`,
  );
}
