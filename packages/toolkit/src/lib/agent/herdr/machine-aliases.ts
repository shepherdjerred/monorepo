import { z } from "zod";
import {
  defaultAgentRunner,
  type AgentCommandRunner,
} from "#lib/agent/herdr.ts";
import { nonEmpty, tryMachineId } from "#lib/agent/identity-subagent.ts";
import { LocalTerminalIdSchema } from "#lib/agent/usage-types.ts";

const HcMachineListSchema = z.object({
  machines: z.array(
    z.object({
      name: z.string(),
      host: z.string().nullish(),
      target: z.string().nullish(),
      id: z.string().nullish(),
    }),
  ),
});

export type RemoteTerminalTarget = {
  readonly machine: string;
  readonly terminalId: string;
};

/** Parses `<machine>/<t...>` targets, ignoring `hc://` URIs and non-terminal paths. */
export function parseRemoteTerminalTarget(
  target: string,
): RemoteTerminalTarget | null {
  if (/^hc:\/\//iu.test(target)) return null;
  const slash = target.lastIndexOf("/");
  if (slash <= 0) return null;
  const machine = nonEmpty(target.slice(0, slash));
  const terminal = LocalTerminalIdSchema.safeParse(target.slice(slash + 1));
  if (machine === undefined || !terminal.success) return null;
  return { machine, terminalId: terminal.data };
}

/**
 * Resolves a Herdr machine alias (e.g. `desktop`) to alternate registry host/core
 * identifiers (e.g. `jerred-desktop`) using `hc machine ls --json`.
 */
export async function resolveHerdrMachineAliases(
  machine: string,
  runner: AgentCommandRunner = defaultAgentRunner,
): Promise<readonly string[]> {
  try {
    const result = await runner(["hc", "machine", "ls", "--json"], {
      timeoutMs: 2000,
    });
    if (result.exitCode !== 0 || result.stdout.trim().length === 0) return [];
    const parsed = HcMachineListSchema.safeParse(JSON.parse(result.stdout));
    if (!parsed.success) return [];
    const want = machine.trim().toLowerCase();
    const matched = parsed.data.machines.find(
      (entry) => entry.name.trim().toLowerCase() === want,
    );
    if (matched === undefined) return [];
    const candidates = new Set<string>();
    for (const raw of [matched.host, matched.target, matched.id]) {
      const value = nonEmpty(raw);
      if (value === undefined) continue;
      const normalized = tryMachineId(value) ?? value.toLowerCase();
      if (normalized !== want) candidates.add(normalized);
    }
    return [...candidates];
  } catch {
    return [];
  }
}
