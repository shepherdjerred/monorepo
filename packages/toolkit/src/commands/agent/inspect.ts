import { parseArgs } from "node:util";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import {
  agentInspect,
  type AgentInspectClient,
  type AgentInspectResult,
} from "#lib/agent/herdr/inspect.ts";
import type { AgentUsage } from "#lib/agent/usage-types.ts";
import { formatAgentProfile, formatOwnership } from "#commands/agent-format.ts";
import { required } from "#commands/tracker/options.ts";

export type InspectCommandDeps = {
  readonly openClient?:
    | ((baseUrl: string | undefined) => Promise<AgentInspectClient>)
    | undefined;
  readonly readUsage?:
    | ((
        ids: readonly string[],
      ) => Promise<{ terminals: Record<string, AgentUsage> }>)
    | undefined;
  readonly hostname?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
};

export function formatAgentInspect(result: AgentInspectResult): string {
  const lines = [
    formatAgentProfile({ ...result.profile, agent: result.agent }),
    "",
    "Live telemetry:",
    `  Local:      ${result.local ? "yes" : "no"}${result.live.terminalId === null ? "" : ` (${result.live.terminalId})`}`,
    `  Context:    ${result.live.contextUsedPercent === null ? "-" : `${String(result.live.contextUsedPercent)}%`}`,
    `  Model:      ${result.live.model ?? "-"}${result.live.modelSource === null ? "" : ` (${result.live.modelSource})`}`,
    `  Effort:     ${result.live.effort ?? "-"}${result.live.effortSource === null ? "" : ` (${result.live.effortSource})`}`,
    `  Cost:       ${result.live.costUsd === null ? "-" : `$${result.live.costUsd.toFixed(4)}`}`,
    "",
    "Ownership:",
    formatOwnership(result.ownership),
  ];
  return lines.join("\n");
}

export async function handleInspectSubcommand(
  args: string[],
  deps: InspectCommandDeps = {},
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const target = required(
    positionals[0],
    "Target (agent key, hcAddress, AI-N, FM-N, PR#N, etc.)",
  );
  const openClient =
    deps.openClient ?? ((baseUrl) => createAgentsClient({ baseUrl }));
  const client = await openClient(values["agents-url"]);
  const result = await agentInspect(
    {
      client,
      readUsage: deps.readUsage,
      hostname: deps.hostname,
      env: deps.env,
    },
    target,
  );
  console.log(
    values.json ? JSON.stringify(result) : formatAgentInspect(result),
  );
}
