import type {
  ApprovalDecision,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalDescriptor } from "#src/node/broker-actions.ts";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";

export type CliGateOutcome =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly reason: string }
  | {
      readonly decision: "require_approval";
      readonly descriptor: ApprovalDescriptor;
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

export async function runGatedHostCli(options: {
  readonly req: Extract<BrokerRequest, { action: "host_cli" }>;
  readonly classify: (args: readonly string[]) => CliGateOutcome;
  readonly isAutonomous: boolean;
  readonly autonomousError: string;
  readonly rejectionLabel: string;
  readonly requestApproval: (
    approvalId: string,
    descriptor: ApprovalDescriptor,
  ) => Promise<ApprovalDecision>;
  readonly execute: HostCliExecutor;
}): Promise<BrokerResponse> {
  const classified = options.classify(options.req.args);
  if (classified.decision === "allow") {
    return options.execute(options.req);
  }
  if (classified.decision === "deny") {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: `${classified.reason}\n`,
      error: classified.reason,
    };
  }

  if (options.isAutonomous) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: `${options.autonomousError}\n`,
      error: options.autonomousError,
    };
  }

  const approvalId = `apr-${crypto.randomUUID().slice(0, 8)}`;
  const decision = await options.requestApproval(
    approvalId,
    classified.descriptor,
  );
  if (decision === "deny" || decision === "expired") {
    const msg = `${options.rejectionLabel} ${decision} by operator.`;
    return {
      ok: false,
      approvalId,
      decision,
      exitCode: 1,
      stdout: "",
      stderr: `${msg}\n`,
      error: msg,
    };
  }

  const execRes = await options.execute(options.req);
  return { ...execRes, approvalId, decision };
}
