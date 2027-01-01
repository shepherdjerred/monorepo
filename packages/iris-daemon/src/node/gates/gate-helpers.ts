import type {
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import type { ApprovalDescriptor } from "#src/node/permissions/action-item.ts";
import type { AskOutcome } from "#src/node/permissions/permission-gate.ts";

export type HostCliRequest = Extract<BrokerRequest, { action: "host_cli" }>;

export type CliGateOutcome =
  | {
      readonly decision: "allow";
      /** Fine when Jerred asked for it in a chat, not on an unattended run. */
      readonly blockedOnHeartbeat?: true;
    }
  | { readonly decision: "deny"; readonly reason: string }
  | {
      readonly decision: "require_approval";
      readonly descriptor: ApprovalDescriptor;
    };

export type GateContext = {
  readonly workspaceDir: string;
  readonly extraAllowedRoots: readonly string[];
  readonly execute: HostCliExecutor;
};

/** Which of a tool's commands run straight away, need approval, or can't run. */
export type HostCliGate = {
  readonly label: string;
  readonly autonomousError: string;
  readonly classify: (
    req: HostCliRequest,
    context: GateContext,
  ) => CliGateOutcome | Promise<CliGateOutcome>;
};

export function extractFlagValue(
  args: readonly string[],
  flagName: string,
): string | undefined {
  const lowerFlag = flagName.toLowerCase();
  const prefix = `${lowerFlag}=`;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    const lower = token.toLowerCase();
    if (lower === lowerFlag) {
      const next = args[i + 1];
      return next === undefined || next === "" ? undefined : next;
    }
    if (lower.startsWith(prefix)) {
      const val = token.slice(prefix.length);
      return val === "" ? undefined : val;
    }
  }
  return undefined;
}

export function extractCliPositionals(
  args: readonly string[],
  flagsWithValue: ReadonlySet<string>,
  options: { readonly allowNegativeNumbers?: boolean } = {},
): string[] {
  const positionals: string[] = [];
  let skipNext = false;
  let endOfFlags = false;
  for (const token of args) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (!endOfFlags && token === "--") {
      endOfFlags = true;
      continue;
    }
    const isNegNumber =
      options.allowNegativeNumbers === true && /^-\d/u.test(token);
    if (!endOfFlags && !isNegNumber && token.startsWith("-")) {
      const lower = token.toLowerCase();
      if (!lower.includes("=") && flagsWithValue.has(lower)) {
        skipNext = true;
      }
      continue;
    }
    positionals.push(token);
  }
  return positionals;
}

function refuse(error: string, outcome?: AskOutcome): BrokerResponse {
  return {
    ok: false,
    exitCode: 1,
    stdout: "",
    stderr: `${error}\n`,
    error,
    ...(outcome?.approvalId === undefined
      ? {}
      : { approvalId: outcome.approvalId }),
    ...(outcome?.decision === undefined ? {} : { decision: outcome.decision }),
  };
}

/** Runs a tool's command, asking first when its gate says to. */
export async function runGatedHostCli(options: {
  readonly req: HostCliRequest;
  readonly gate: HostCliGate;
  readonly context: GateContext;
  readonly isAutonomous: boolean;
  readonly authorize: (descriptor: ApprovalDescriptor) => Promise<AskOutcome>;
}): Promise<BrokerResponse> {
  const { req, gate, context } = options;
  const classified = await gate.classify(req, context);
  if (classified.decision === "deny") return refuse(classified.reason);
  if (
    options.isAutonomous &&
    (classified.decision === "require_approval" ||
      classified.blockedOnHeartbeat === true)
  ) {
    return refuse(gate.autonomousError);
  }
  if (classified.decision === "allow") return context.execute(req);

  const asked = await options.authorize(classified.descriptor);
  if (!asked.allowed) {
    return refuse(`${gate.label} was not run. ${asked.error}`, asked);
  }
  const result = await context.execute(req);
  return { ...result, approvalId: asked.approvalId, decision: asked.decision };
}
