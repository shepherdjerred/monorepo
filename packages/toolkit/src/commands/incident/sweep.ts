import type { ActorInput } from "@shepherdjerred/incidents/contract";
import type { IncidentRuntime as IncidentCommandContext } from "#lib/incidents/runtime.ts";
import { sweepIncidents } from "#lib/incidents/sweep.ts";
import { result, type IncidentResult } from "./format.ts";
import { INCIDENT_EXIT } from "./options.ts";

/** The sweep runs unattended, so it has no agent session to name itself after. */
const SWEEP_ACTOR: ActorInput = {
  key: "system:incident-sweep",
  kind: "system",
  name: "incident sweep",
};

export async function incidentSweepCommand(
  context: IncidentCommandContext,
): Promise<IncidentResult> {
  const report = await sweepIncidents({
    ...context,
    actor: SWEEP_ACTOR,
    now: context.scheduler.now,
  });
  return result(
    INCIDENT_EXIT.ok,
    report,
    [
      ...report.spawned.map(
        (item) => `Spawned a ${item.provider} commander for ${item.incident}.`,
      ),
      ...report.spawnFailed.map(
        (item) => `Spawn failed for ${item.incident}: ${item.error}`,
      ),
      ...report.exhausted.map(
        (incident) => `${incident}: auto-dispatch used up; take it by hand.`,
      ),
      `Oldest unowned incident: ${String(report.oldestUnownedSeconds)}s.`,
    ].join("\n"),
  );
}
