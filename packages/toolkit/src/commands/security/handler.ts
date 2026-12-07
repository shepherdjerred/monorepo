import { TRPCClientError } from "@trpc/client";
import { ZodError } from "zod";
import { securityRefusal } from "#lib/security/client.ts";
import { buildSecurityRuntime } from "#lib/security/runtime.ts";
import { bunGitDiffRunner, resolveGitRepoRoot } from "#lib/security/stale.ts";
import type { SecurityCommandContext } from "#commands/security/context.ts";
import type { SecurityResult } from "#commands/security/format.ts";
import {
  SECURITY_HELP,
  helpForSecurityCommand,
} from "#commands/security/help.ts";
import {
  SECURITY_EXIT,
  SecurityUsageError,
  parseSecurityArgs,
  type SecurityOptions,
} from "#commands/security/options.ts";
import {
  findingsCommand,
  learningsCommand,
  scansCommand,
} from "#commands/security/records.ts";
import {
  pointsCommand,
  projectsCommand,
  staleCommand,
  submodulesCommand,
  summaryCommand,
} from "#commands/security/surface.ts";

export type SecurityContextFactory = (
  options: SecurityOptions,
) => Promise<SecurityCommandContext>;

async function buildDefaultContext(
  options: SecurityOptions,
): Promise<SecurityCommandContext> {
  const runtime = await buildSecurityRuntime({
    url: options.url,
    actorKey: options["actor-key"],
    actorKind: options["actor-kind"],
    actorName: options["actor-name"],
  });
  return {
    ...runtime,
    readStdin: () => Bun.stdin.text(),
    gitDiff: bunGitDiffRunner,
    resolveRepoRoot: (explicitDir) => resolveGitRepoRoot(explicitDir),
  };
}

function formatZodIssues(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "value"} ${issue.message}`)
    .join("; ");
}

/** Map any failure to an exit code and structured JSON/text payload. Never throws. */
export function failureResult(error: unknown): SecurityResult {
  if (error instanceof SecurityUsageError || error instanceof ZodError) {
    const text =
      error instanceof ZodError
        ? `Invalid input: ${formatZodIssues(error)}`
        : error.message;
    return {
      exitCode: SECURITY_EXIT.usage,
      json: { error: { code: "USAGE", message: text } },
      text,
    };
  }
  const refusal = securityRefusal(error);
  if (refusal !== null) {
    const text = `${refusal.code}: ${refusal.message}`;
    return {
      exitCode: SECURITY_EXIT.failure,
      json: { error: { code: refusal.code, message: refusal.message } },
      text,
    };
  }
  const detail = error instanceof Error ? error.message : String(error);
  const transport = error instanceof TRPCClientError;
  const text = transport
    ? `Security request failed: ${detail}`
    : `toolkit security: ${detail}`;
  return {
    exitCode: SECURITY_EXIT.failure,
    json: {
      error: { code: transport ? "UNAVAILABLE" : "FAILED", message: text },
    },
    text,
  };
}

function dispatch(
  context: SecurityCommandContext,
  subcommand: string,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (subcommand) {
    case "summary":
      return summaryCommand(context, positionals, options);
    case "stale":
      return staleCommand(context, positionals, options);
    case "projects":
      return projectsCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    case "submodules":
      return submodulesCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    case "points":
      return pointsCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    case "findings":
      return findingsCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    case "scans":
      return scansCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    case "learnings":
      return learningsCommand(
        context,
        positionals[0],
        positionals.slice(1),
        options,
      );
    default:
      throw new SecurityUsageError(
        `Unknown security command "${subcommand}"; run toolkit security --help`,
      );
  }
}

/** Parse, execute, and convert any error into a `SecurityResult`. */
export async function executeSecurityCommand(
  createContext: SecurityContextFactory,
  subcommand: string | undefined,
  args: string[],
): Promise<SecurityResult> {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h"
  ) {
    return {
      exitCode: SECURITY_EXIT.ok,
      json: { help: SECURITY_HELP },
      text: SECURITY_HELP.trimEnd(),
    };
  }
  if (args.includes("--help") || args.includes("-h")) {
    const help = helpForSecurityCommand(subcommand);
    return {
      exitCode: SECURITY_EXIT.ok,
      json: { help },
      text: help.trimEnd(),
    };
  }
  try {
    const { values, positionals } = parseSecurityArgs(args);
    const context = await createContext(values);
    return await dispatch(context, subcommand, positionals, values);
  } catch (error) {
    return failureResult(error);
  }
}

function printResult(outcome: SecurityResult, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(outcome.json, null, 2));
    return;
  }
  if (outcome.text === "") return;
  const stream =
    outcome.exitCode === SECURITY_EXIT.ok ? process.stdout : process.stderr;
  stream.write(`${outcome.text}\n`);
}

export async function handleSecurityCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  const isHelpRequest =
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h");
  const outcome = await executeSecurityCommand(
    buildDefaultContext,
    subcommand,
    args,
  );
  printResult(outcome, !isHelpRequest && args.includes("--json"));
  process.exitCode = outcome.exitCode;
}
