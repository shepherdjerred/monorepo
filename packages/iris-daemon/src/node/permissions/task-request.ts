import type {
  BrokerRequest,
  BrokerResponse,
  HostCliTool,
} from "@shepherdjerred/iris-protocol/approvals";
import type { TaskItem } from "@shepherdjerred/iris-protocol/permissions";
import type { GateContext, HostCliGate } from "#src/node/gates/gate-helpers.ts";
import { isGuardedTool, type GuardClient } from "#src/guard/client.ts";
import { toActionItem } from "#src/node/permissions/action-item.ts";
import type { PermissionGate } from "#src/node/permissions/permission-gate.ts";
import {
  decideEgress,
  type EgressDecision,
} from "#src/node/sandbox/egress-policy.ts";
import { describeSite } from "#src/node/sandbox/site-access.ts";

type TaskGates = Readonly<Partial<Record<HostCliTool, HostCliGate>>>;
type TaskRequest = Extract<BrokerRequest, { action: "approve_task" }>;

function refuse(error: string): BrokerResponse {
  return { ok: false, exitCode: 1, error };
}

function succeed(stdout: string): BrokerResponse {
  return { ok: true, exitCode: 0, stdout: `${stdout}\n` };
}

type Collected =
  | { readonly items: readonly TaskItem[] }
  | { readonly refusal: string };

/** What one listed command needs: nothing, an approval, or it's not allowed. */
async function describeCommand(
  req: TaskRequest,
  item: Extract<TaskRequest["items"][number], { type: "command" }>,
  options: {
    readonly gates: TaskGates;
    readonly context: GateContext;
    readonly guard: GuardClient | null;
  },
): Promise<Collected> {
  const { gates, context, guard } = options;
  const gate = gates[item.tool];
  if (gate === undefined) return { items: [] };
  if (guard !== null && isGuardedTool(item.tool)) {
    const reply = await guard.send(
      "describe",
      { ...item, sessionId: req.sessionId },
      false,
    );
    if (reply.outcome === "refused") return { refusal: reply.reason };
    if (reply.outcome !== "needs_approval") return { items: [] };
    const reason = item.reason ?? reply.item.reason;
    return {
      items: [{ ...reply.item, ...(reason === undefined ? {} : { reason }) }],
    };
  }
  const command: BrokerRequest = {
    action: "host_cli",
    sessionId: req.sessionId,
    idempotencyKey: req.idempotencyKey,
    tool: item.tool,
    args: item.args,
  };
  const outcome = await gate.classify(command, context);
  if (outcome.decision === "allow") return { items: [] };
  if (outcome.decision === "deny") {
    return {
      refusal: `${item.tool} ${item.args.join(" ")}: ${outcome.reason}`,
    };
  }
  const reason = item.reason ?? outcome.descriptor.reason;
  return {
    items: [
      await toActionItem(
        { ...outcome.descriptor, ...(reason === undefined ? {} : { reason }) },
        command,
        context.workspaceDir,
      ),
    ],
  };
}

/** Only homelab sites can be asked for. The public internet is already open. */
function collectSite(
  decision: EgressDecision,
  reason: string | undefined,
): Collected {
  if (decision.ok) return { items: [] };
  return decision.site === undefined
    ? { refusal: decision.reason }
    : { items: [describeSite(decision.site.host, reason)] };
}

/**
 * Asks once for everything a task needs. Each command goes through the same
 * gate as when it runs, so the list shows what will happen, and running
 * anything else later asks again.
 */
export async function requestTaskApproval(options: {
  readonly req: TaskRequest;
  readonly isAutonomous: boolean;
  readonly permissions: PermissionGate;
  readonly gates: TaskGates;
  readonly context: GateContext;
  readonly guard: GuardClient | null;
  readonly decideSite?: (host: string, port: number) => Promise<EgressDecision>;
}): Promise<BrokerResponse> {
  const decideSite = options.decideSite ?? decideEgress;
  const { req, permissions } = options;
  if (options.isAutonomous) {
    return refuse(
      "Denied: autonomous heartbeat runs cannot ask for a task's approval. Ask Jerred in an interactive chat.",
    );
  }

  const items: TaskItem[] = [];
  for (const item of req.items) {
    const collected: Collected =
      item.type === "fill"
        ? { items: [item] }
        : item.type === "site"
          ? collectSite(await decideSite(item.host, 443), item.reason)
          : await describeCommand(req, item, options);
    if ("refusal" in collected) return refuse(collected.refusal);
    items.push(...collected.items);
  }

  try {
    const covered =
      items.length === 0
        ? []
        : await permissions.vault.checkCovered({
            chatId: req.sessionId,
            items,
          });
    const missing = items.filter((_item, index) => covered[index] !== true);
    if (missing.length === 0) {
      return succeed("Nothing here needs approval. Go ahead.");
    }
    const asked = await permissions.askForTask(req, req.title, missing);
    return asked.allowed
      ? {
          ...succeed(
            "Approved. Run these exact commands and fills now: the approval covers nothing else.",
          ),
          approvalId: asked.approvalId,
          decision: asked.decision,
        }
      : { ...asked, ok: false, exitCode: 1 };
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
}
