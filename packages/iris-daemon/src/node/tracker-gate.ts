import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type {
  CliGateOutcome,
  HostCliGate,
} from "#src/node/gates/gate-helpers.ts";
import {
  allFlags,
  classifyTopLevelTrackerCommand,
  firstFlag,
  type ParsedTrackerCli,
} from "#src/node/tracker-gate-classify.ts";

/** Each of these touches one thing, and Tracker keeps what was there before. */
const EASILY_UNDONE = new Set([
  "issue create",
  "issue update",
  "issue attach",
  "issue relate",
  "issue vote",
  "issue comment add",
  "issue comment update",
  "view create",
  "label create",
]);

const MAX_PREVIEW_CHARS = 800;

const BLOCKED_FLAGS = new Set([
  "--url",
  "--actor-key",
  "--actor-kind",
  "--actor-name",
]);

const BOOLEAN_FLAGS = new Set([
  "--json",
  "--help",
  "-h",
  "--include-archived",
  "--all-states",
  "--overdue",
  "--archive",
  "--unarchive",
  "--remove",
  "--mutation",
]);

const FILE_VALUE_FLAGS = new Set(["--description-file", "--body-file"]);

function pushFlagValue(
  flags: Map<string, string[]>,
  flag: string,
  value: string,
): void {
  const existing = flags.get(flag);
  if (existing === undefined) flags.set(flag, [value]);
  else existing.push(value);
}

function consumeFlagToken(options: {
  readonly token: string;
  readonly nextToken: string | undefined;
  readonly flags: Map<string, string[]>;
  readonly bools: Set<string>;
}): { readonly consumedNext: boolean; readonly blockedReason: string | null } {
  const { token, nextToken, flags, bools } = options;
  const eqIdx = token.indexOf("=");
  const flagName = eqIdx === -1 ? token : token.slice(0, eqIdx);
  if (BLOCKED_FLAGS.has(flagName)) {
    return {
      consumedNext: false,
      blockedReason: `Blocked: flag "${flagName}" is not permitted from sandboxed Iris.`,
    };
  }
  if (eqIdx !== -1) {
    pushFlagValue(flags, flagName, token.slice(eqIdx + 1));
    return { consumedNext: false, blockedReason: null };
  }
  if (nextToken === undefined || BOOLEAN_FLAGS.has(flagName)) {
    bools.add(flagName);
    return { consumedNext: false, blockedReason: null };
  }
  pushFlagValue(flags, flagName, nextToken);
  return { consumedNext: true, blockedReason: null };
}

function parseCliTokens(args: readonly string[]): ParsedTrackerCli {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const bools = new Set<string>();
  let endOfFlags = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (!endOfFlags && token === "--") {
      endOfFlags = true;
      continue;
    }
    if (endOfFlags || !token.startsWith("-")) {
      positionals.push(token);
      continue;
    }
    const step = consumeFlagToken({
      token,
      nextToken: args[i + 1],
      flags,
      bools,
    });
    if (step.blockedReason !== null) {
      return { positionals, flags, bools, blockedReason: step.blockedReason };
    }
    if (step.consumedNext) i += 1;
  }
  return { positionals, flags, bools, blockedReason: null };
}

async function resolveSafePath(
  rawPath: string,
  baseDir: string,
): Promise<string> {
  const abs = path.resolve(baseDir, rawPath);
  try {
    return await realpath(abs);
  } catch {
    try {
      const parent = await realpath(path.dirname(abs));
      return path.join(parent, path.basename(abs));
    } catch {
      return abs;
    }
  }
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function validateFilePaths(
  paths: readonly string[],
  workspaceDir: string,
  extraAllowedRoots: readonly string[],
): Promise<string | null> {
  if (paths.length === 0) return null;
  const rawRoots = [workspaceDir, ...extraAllowedRoots];
  const allowedRoots = await Promise.all(
    rawRoots.map((root) => resolveSafePath(root, "/")),
  );
  for (const candidate of paths) {
    const resolved = await resolveSafePath(candidate, workspaceDir);
    if (!allowedRoots.some((root) => isInsideRoot(resolved, root))) {
      return `Blocked: file path "${candidate}" must stay inside the Iris workspace, this chat, or $TMPDIR.`;
    }
  }
  return null;
}

async function readBodyPreview(
  parsed: ParsedTrackerCli,
  workspaceDir: string,
): Promise<{ readonly bodyPreview: string; readonly truncated: boolean }> {
  const inline =
    firstFlag(parsed, "--description") ?? firstFlag(parsed, "--body");
  if (inline !== undefined) {
    return {
      bodyPreview: inline.slice(0, MAX_PREVIEW_CHARS),
      truncated: inline.length > MAX_PREVIEW_CHARS,
    };
  }
  const fileArg =
    firstFlag(parsed, "--description-file") ?? firstFlag(parsed, "--body-file");
  if (fileArg !== undefined) {
    const resolved = await resolveSafePath(fileArg, workspaceDir);
    const content = await readFile(resolved, "utf8").catch(() => "");
    return {
      bodyPreview: content.slice(0, MAX_PREVIEW_CHARS),
      truncated: content.length > MAX_PREVIEW_CHARS,
    };
  }
  return { bodyPreview: "", truncated: false };
}

/** Every file the command would read. */
function collectFilePaths(parsed: ReturnType<typeof parseCliTokens>): string[] {
  const filePaths: string[] = [];
  for (const flag of FILE_VALUE_FLAGS) {
    const vals = parsed.flags.get(flag);
    if (vals !== undefined) filePaths.push(...vals);
  }
  const [cmd = "", action = "", , ...attachFiles] = parsed.positionals;
  if (cmd.toLowerCase() === "issue" && action.toLowerCase() === "attach") {
    filePaths.push(...attachFiles);
  }
  return filePaths;
}

export async function classifyTrackerCliArgs(
  args: readonly string[],
  options: {
    readonly workspaceDir: string;
    readonly extraAllowedRoots?: readonly string[];
  },
): Promise<CliGateOutcome> {
  const parsed = parseCliTokens(args);
  if (parsed.blockedReason !== null) {
    return { decision: "deny", reason: parsed.blockedReason };
  }

  const pathErr = await validateFilePaths(
    collectFilePaths(parsed),
    options.workspaceDir,
    options.extraAllowedRoots ?? [],
  );
  if (pathErr !== null) return { decision: "deny", reason: pathErr };

  const plan = classifyTopLevelTrackerCommand(parsed);
  if (plan === "read") return { decision: "allow" };
  if (EASILY_UNDONE.has(plan.operation)) {
    return { decision: "allow", blockedOnHeartbeat: true };
  }

  const { bodyPreview, truncated } = await readBodyPreview(
    parsed,
    options.workspaceDir,
  );

  return {
    decision: "require_approval",
    descriptor: {
      kind: "tracker_write",
      scopeKey: `tracker:${plan.team}:${plan.operation}`,
      scopeLabel: `Tracker ${plan.operation} in ${plan.team}`,
      onceOnly: plan.destructive || plan.operation.startsWith("api "),
      summary: plan.summary,
      details: {
        operation: plan.operation,
        team: plan.team,
        targets: [...plan.targets],
        title: firstFlag(parsed, "--title") ?? "",
        project: firstFlag(parsed, "--project") ?? "",
        state: firstFlag(parsed, "--state") ?? "",
        labels: allFlags(parsed, "--label", "--add-label"),
        bodyPreview,
        truncated,
        destructive: plan.destructive,
        args: [...args],
      },
    },
  };
}

export const TRACKER_GATE: HostCliGate = {
  label: "The Tracker change",
  autonomousError:
    "Denied: autonomous heartbeat runs cannot mutate Tracker SJ issues. Ask Jerred in an interactive chat.",
  classify: (req, context) => classifyTrackerCliArgs(req.args, context),
};
