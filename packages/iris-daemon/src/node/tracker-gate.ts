import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type {
  ApprovalDecision,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalDescriptor } from "#src/node/broker-actions.ts";
import {
  allFlags,
  classifyTopLevelTrackerCommand,
  firstFlag,
  type ParsedTrackerCli,
} from "#src/node/tracker-gate-classify.ts";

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

export type TrackerGateOutcome =
  | { readonly ok: false; readonly error: string }
  | { readonly ok: true; readonly needsApproval: false }
  | {
      readonly ok: true;
      readonly needsApproval: true;
      readonly descriptor: ApprovalDescriptor;
    };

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
  const rawRoots = [workspaceDir, ...extraAllowedRoots, "/tmp", "/private/tmp"];
  const allowedRoots = await Promise.all(
    rawRoots.map((root) => resolveSafePath(root, "/")),
  );
  for (const candidate of paths) {
    const resolved = await resolveSafePath(candidate, workspaceDir);
    if (!allowedRoots.some((root) => isInsideRoot(resolved, root))) {
      return `Blocked: file path "${candidate}" must stay inside Iris workspace, active session, or /tmp.`;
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

export async function classifyTrackerCliArgs(
  args: readonly string[],
  options: {
    readonly workspaceDir: string;
    readonly extraAllowedRoots?: readonly string[];
  },
): Promise<TrackerGateOutcome> {
  const parsed = parseCliTokens(args);
  if (parsed.blockedReason !== null) {
    return { ok: false, error: parsed.blockedReason };
  }

  const filePaths: string[] = [];
  for (const flag of FILE_VALUE_FLAGS) {
    const vals = parsed.flags.get(flag);
    if (vals !== undefined) filePaths.push(...vals);
  }
  const [cmd = "", action = "", , ...attachFiles] = parsed.positionals;
  if (cmd.toLowerCase() === "issue" && action.toLowerCase() === "attach") {
    filePaths.push(...attachFiles);
  }
  const pathErr = await validateFilePaths(
    filePaths,
    options.workspaceDir,
    options.extraAllowedRoots ?? [],
  );
  if (pathErr !== null) return { ok: false, error: pathErr };

  const plan = classifyTopLevelTrackerCommand(parsed);
  if (plan === "read") return { ok: true, needsApproval: false };

  const { bodyPreview, truncated } = await readBodyPreview(
    parsed,
    options.workspaceDir,
  );
  const scopeKey = plan.destructive
    ? `tracker:${plan.team}:delete`
    : `tracker:${plan.team}`;

  return {
    ok: true,
    needsApproval: true,
    descriptor: {
      kind: "tracker_write",
      scopeKey,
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
        allowTimedGrant: !plan.destructive,
        destructive: plan.destructive,
        args: [...args],
      },
    },
  };
}

export async function runGatedTrackerHostCli(options: {
  readonly req: Extract<BrokerRequest, { action: "host_cli" }>;
  readonly workspaceDir: string;
  readonly extraAllowedRoots: readonly string[];
  readonly isAutonomous: boolean;
  readonly requestApproval: (
    approvalId: string,
    descriptor: ApprovalDescriptor,
  ) => Promise<ApprovalDecision>;
  readonly execute: (
    req: Extract<BrokerRequest, { action: "host_cli" }>,
  ) => Promise<BrokerResponse>;
}): Promise<BrokerResponse> {
  const classified = await classifyTrackerCliArgs(options.req.args, {
    workspaceDir: options.workspaceDir,
    extraAllowedRoots: options.extraAllowedRoots,
  });
  if (!classified.ok) {
    return {
      ok: false,
      exitCode: 1,
      stderr: `${classified.error}\n`,
      error: classified.error,
    };
  }
  if (!classified.needsApproval) return options.execute(options.req);
  if (options.isAutonomous) {
    const msg =
      "Denied: autonomous heartbeat runs cannot mutate Tracker SJ issues. Ask Jerred in an interactive chat.";
    return { ok: false, exitCode: 1, stderr: `${msg}\n`, error: msg };
  }
  const approvalId = `apr-${crypto.randomUUID().slice(0, 8)}`;
  const decision = await options.requestApproval(
    approvalId,
    classified.descriptor,
  );
  if (decision === "deny" || decision === "expired") {
    return {
      ok: false,
      approvalId,
      decision,
      exitCode: 1,
      error: `Request ${decision} by operator`,
    };
  }
  const result = await options.execute(options.req);
  return { ...result, approvalId, decision };
}
