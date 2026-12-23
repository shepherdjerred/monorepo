import type {
  AckWakeupInput,
  AgentWakeup,
} from "@shepherdjerred/agent-identity/wakeup-contract";
import type { AgentsClient } from "#lib/agent/client.ts";
import type { HerdrClient, HerdrTerminal } from "#lib/agent/herdr.ts";
import type { DaemonTerminalSnapshot } from "#lib/agent/state.ts";

const DEFAULT_CLAIM_LIMIT = 10;
const BLOCKED_SEND_PATTERN = /blocked|waiting for a person|--force/iu;

export type DeliverPendingWakeupsInput = {
  readonly hostname: string;
  readonly machineId: string;
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
  readonly liveSnapshots: readonly DaemonTerminalSnapshot[];
  readonly herdr: Pick<HerdrClient, "send"> & Partial<Pick<HerdrClient, "get">>;
  readonly claimPendingWakeups: AgentsClient["claimPendingWakeups"];
  readonly ackWakeup: AgentsClient["ackWakeup"];
  readonly limit?: number | undefined;
};

export type DeliverPendingWakeupsResult = {
  readonly claimedCount: number;
  readonly deliveredCount: number;
  readonly suppressedCount: number;
  readonly failedCount: number;
  readonly warnings: readonly string[];
};

function bareTerminalOf(wakeup: AgentWakeup): string | null {
  const direct = wakeup.hcTerminal?.trim();
  if (direct !== undefined && direct.length > 0) return direct;
  const address = wakeup.hcAddress?.trim();
  if (address === undefined || address.length === 0) return null;
  const stripped = address.replace(/^hc:\/\//iu, "");
  const slash = stripped.lastIndexOf("/");
  const bare = (slash === -1 ? stripped : stripped.slice(slash + 1)).trim();
  return bare.length > 0 ? bare : null;
}

function isBlockedState(state: string | null | undefined): boolean {
  return state?.trim().toLowerCase() === "blocked";
}

async function safeAck(
  ackWakeup: AgentsClient["ackWakeup"],
  input: AckWakeupInput,
  warnings: string[],
): Promise<void> {
  try {
    await ackWakeup(input);
  } catch (error: unknown) {
    warnings.push(
      `Failed to acknowledge wakeup ${input.id} (${input.outcome}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function checkTerminalDeliveryEligibility(params: {
  readonly wakeup: AgentWakeup;
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
  readonly snapshotByAddress: ReadonlyMap<string, DaemonTerminalSnapshot>;
  readonly getTerminal?: HerdrClient["get"] | undefined;
}): Promise<
  | { readonly deliverable: true; readonly address: string }
  | { readonly deliverable: false; readonly reason: string }
> {
  const targetBare = bareTerminalOf(params.wakeup);
  if (targetBare === null) {
    return { deliverable: false, reason: "missing_terminal_id" };
  }
  const terminal = params.terminals.find((item) => item.bare === targetBare);
  if (terminal === undefined || params.bareShells.has(terminal.address)) {
    return { deliverable: false, reason: "terminal_not_live" };
  }
  if (isBlockedState(terminal.state)) {
    return { deliverable: false, reason: "terminal_blocked" };
  }
  const snapshot = params.snapshotByAddress.get(terminal.address);
  if (
    snapshot?.agentKey !== undefined &&
    snapshot.agentKey !== params.wakeup.agentKey
  ) {
    return { deliverable: false, reason: "terminal_reused_by_other_agent" };
  }
  if (params.getTerminal !== undefined) {
    const live = await params.getTerminal(terminal.address).catch(() => null);
    if (live === null) {
      return { deliverable: false, reason: "terminal_not_live" };
    }
    if (isBlockedState(live.state)) {
      return { deliverable: false, reason: "terminal_blocked" };
    }
  }
  return { deliverable: true, address: terminal.address };
}

async function deliverSingleWakeup(params: {
  readonly wakeup: AgentWakeup;
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
  readonly snapshotByAddress: ReadonlyMap<string, DaemonTerminalSnapshot>;
  readonly herdr: DeliverPendingWakeupsInput["herdr"];
  readonly ackWakeup: AgentsClient["ackWakeup"];
  readonly warnings: string[];
}): Promise<"delivered" | "suppressed" | "failed"> {
  const check = await checkTerminalDeliveryEligibility({
    wakeup: params.wakeup,
    terminals: params.terminals,
    bareShells: params.bareShells,
    snapshotByAddress: params.snapshotByAddress,
    getTerminal: params.herdr.get?.bind(params.herdr),
  });

  if (!check.deliverable) {
    await safeAck(
      params.ackWakeup,
      {
        id: params.wakeup.id,
        outcome: "suppressed",
        reason: check.reason,
      },
      params.warnings,
    );
    return "suppressed";
  }

  let sendResult: { exitCode: number; stdout: string; stderr: string };
  try {
    // Never pass force=true so Herdr itself also refuses blocked terminals.
    sendResult = await params.herdr.send(
      check.address,
      params.wakeup.message,
      false,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    params.warnings.push(
      `Failed to send wakeup ${params.wakeup.id} to ${check.address}: ${message}`,
    );
    await safeAck(
      params.ackWakeup,
      {
        id: params.wakeup.id,
        outcome: "failed",
        reason: message.slice(0, 500),
      },
      params.warnings,
    );
    return "failed";
  }

  if (sendResult.exitCode === 0) {
    await safeAck(
      params.ackWakeup,
      { id: params.wakeup.id, outcome: "delivered" },
      params.warnings,
    );
    return "delivered";
  }

  const detail = (sendResult.stderr.trim() || sendResult.stdout.trim()).slice(
    0,
    500,
  );
  if (BLOCKED_SEND_PATTERN.test(detail)) {
    await safeAck(
      params.ackWakeup,
      {
        id: params.wakeup.id,
        outcome: "suppressed",
        reason: "herdr_refused_blocked",
      },
      params.warnings,
    );
    return "suppressed";
  }

  const reason =
    detail.length > 0
      ? detail
      : `hc send exited ${String(sendResult.exitCode)}`;
  params.warnings.push(
    `Wakeup ${params.wakeup.id} delivery to ${check.address} failed: ${reason}`,
  );
  await safeAck(
    params.ackWakeup,
    { id: params.wakeup.id, outcome: "failed", reason },
    params.warnings,
  );
  return "failed";
}

/**
 * Claims pending wakeups for this host, verifies each target Herdr terminal is
 * live and not blocked, delivers via `hc send`, and acknowledges outcome.
 */
export async function deliverPendingWakeups(
  input: DeliverPendingWakeupsInput,
): Promise<DeliverPendingWakeupsResult> {
  const warnings: string[] = [];
  let items: readonly AgentWakeup[];
  try {
    const response = await input.claimPendingWakeups({
      hostname: input.hostname,
      machineId: input.machineId,
      limit: input.limit ?? DEFAULT_CLAIM_LIMIT,
    });
    items = response.items;
  } catch (error: unknown) {
    warnings.push(
      `Could not claim pending agent wakeups: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      claimedCount: 0,
      deliveredCount: 0,
      suppressedCount: 0,
      failedCount: 0,
      warnings,
    };
  }

  const snapshotByAddress = new Map(
    input.liveSnapshots.map((snapshot) => [snapshot.hcAddress, snapshot]),
  );
  let deliveredCount = 0;
  let suppressedCount = 0;
  let failedCount = 0;

  for (const wakeup of items) {
    const outcome = await deliverSingleWakeup({
      wakeup,
      terminals: input.terminals,
      bareShells: input.bareShells,
      snapshotByAddress,
      herdr: input.herdr,
      ackWakeup: input.ackWakeup,
      warnings,
    });
    if (outcome === "delivered") deliveredCount += 1;
    else if (outcome === "suppressed") suppressedCount += 1;
    else failedCount += 1;
  }

  return {
    claimedCount: items.length,
    deliveredCount,
    suppressedCount,
    failedCount,
    warnings,
  };
}

export async function deliverPendingWakeupsIfSupported(params: {
  readonly hostname: string;
  readonly machineId: string;
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
  readonly liveSnapshots: readonly DaemonTerminalSnapshot[];
  readonly herdr: Partial<Pick<HerdrClient, "send" | "get">>;
  readonly client: Partial<
    Pick<AgentsClient, "claimPendingWakeups" | "ackWakeup">
  >;
  readonly warnings: string[];
}): Promise<{
  readonly wakeupsDelivered: number;
  readonly wakeupsSuppressed: number;
}> {
  if (
    params.herdr.send === undefined ||
    params.client.claimPendingWakeups === undefined ||
    params.client.ackWakeup === undefined
  ) {
    return { wakeupsDelivered: 0, wakeupsSuppressed: 0 };
  }
  const result = await deliverPendingWakeups({
    hostname: params.hostname,
    machineId: params.machineId,
    terminals: params.terminals,
    bareShells: params.bareShells,
    liveSnapshots: params.liveSnapshots,
    herdr: {
      send: params.herdr.send.bind(params.herdr),
      ...(params.herdr.get === undefined
        ? {}
        : { get: params.herdr.get.bind(params.herdr) }),
    },
    claimPendingWakeups: params.client.claimPendingWakeups.bind(params.client),
    ackWakeup: params.client.ackWakeup.bind(params.client),
  });
  params.warnings.push(...result.warnings);
  return {
    wakeupsDelivered: result.deliveredCount,
    wakeupsSuppressed: result.suppressedCount,
  };
}
