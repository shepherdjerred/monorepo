/**
 * `toolkit incident sweep`: one pass that gives unowned incidents a commander
 * when nobody is waiting on them. It shares `wait`'s dispatch budget and the
 * server's dispatch lease, so it never doubles a waiter's spawn.
 */
import type {
  IncidentDetail,
  TakeCommandResult,
} from "@shepherdjerred/incidents/contract";
import { incidentRefusal, type IncidentsApi } from "./client.ts";
import { dispatchCommander, type DispatchDeps } from "./dispatch.ts";
import { dispatchGate } from "./wait.ts";

/** Each spawn is a paid agent session; later sweeps pick up the rest. */
export const MAX_SWEEP_SPAWNS = 1;

const TAKE_NOTE =
  "Nobody was waiting on this unowned incident; toolkit incident sweep is taking over.";

export type SweepDeps = Omit<DispatchDeps, "api"> & {
  readonly api: Pick<
    IncidentsApi,
    "list" | "byRef" | "take" | "releaseDispatch" | "postUpdate"
  >;
};

export type SweepReport = {
  readonly checkedAt: string;
  readonly spawned: readonly { incident: string; provider: string }[];
  readonly spawnFailed: readonly { incident: string; error: string }[];
  /** Unowned incidents that used up their auto-dispatch budget. */
  readonly exhausted: readonly string[];
  /** 0 when every open incident has a commander. */
  readonly oldestUnownedSeconds: number;
  readonly spawnDisabled: boolean;
};

/** When the incident last lost (or never had) a commander. */
function unownedSince(detail: IncidentDetail): number {
  let since = Date.parse(detail.declaredAt);
  for (const event of detail.timeline) {
    // A failed spawn also releases, but nobody owned the incident before it.
    const released =
      event.type === "released" && event.data?.["dispatch"] !== true;
    if (released || event.type === "reopened")
      since = Date.parse(event.createdAt);
  }
  return since;
}

type Take =
  | Extract<TakeCommandResult, { outcome: "dispatching" }>
  | "disabled"
  | "lost";

async function takeLease(deps: SweepDeps, detail: IncidentDetail) {
  try {
    const result = await deps.api.take({
      actor: deps.actor,
      ref: detail.identifier,
      dispatch: true,
      note: TAKE_NOTE,
      // The budget was read at this revision; anything newer re-decides it.
      expectedRevision: detail.revision,
    });
    const taken: Take = result.outcome === "dispatching" ? result : "lost";
    return taken;
  } catch (error) {
    const refusal = incidentRefusal(error);
    if (refusal?.conflict?.code === "stale-revision") return "lost";
    if (refusal?.code === "PRECONDITION_FAILED") return "disabled";
    throw error;
  }
}

type Verdict = "ready" | "wait" | "exhausted";

function verdictFor(detail: IncidentDetail, now: number): Verdict {
  if (detail.command.state !== "none") return "wait";
  const gate = dispatchGate(detail.timeline, now);
  if (gate.kind === "exhausted") return "exhausted";
  return gate.kind === "ready" &&
    now >= Date.parse(detail.command.takeoverEligibleAt)
    ? "ready"
    : "wait";
}

export async function sweepIncidents(deps: SweepDeps): Promise<SweepReport> {
  const open = await deps.api.list({
    state: "open",
    kind: "incident",
    limit: 200,
  });
  const unowned = open
    .filter((incident) => incident.command.state !== "owned")
    .toSorted((a, b) => a.declaredAt.localeCompare(b.declaredAt));
  const spawned: { incident: string; provider: string }[] = [];
  const spawnFailed: { incident: string; error: string }[] = [];
  const exhausted: string[] = [];
  let oldestUnownedSeconds = 0;
  let spawnDisabled = false;

  for (const summary of unowned) {
    const detail = await deps.api.byRef(summary.identifier);
    const { identifier } = detail;
    if (detail.command.state === "owned") continue;
    const now = deps.now();
    oldestUnownedSeconds = Math.max(
      oldestUnownedSeconds,
      Math.floor((now - unownedSince(detail)) / 1000),
    );
    const verdict = verdictFor(detail, now);
    if (verdict === "exhausted") exhausted.push(identifier);
    const full = spawned.length + spawnFailed.length >= MAX_SWEEP_SPAWNS;
    if (verdict !== "ready" || full || spawnDisabled) continue;
    const lease = await takeLease(deps, detail);
    if (lease === "lost") continue;
    if (lease === "disabled") {
      spawnDisabled = true;
      deps.log("Spawning commander sessions is disabled.");
      continue;
    }
    const attempt = await dispatchCommander(deps, identifier, lease);
    if (attempt.error === null)
      spawned.push({ incident: identifier, provider: attempt.provider });
    else spawnFailed.push({ incident: identifier, error: attempt.error });
  }

  return {
    checkedAt: new Date(deps.now()).toISOString(),
    spawned,
    spawnFailed,
    exhausted,
    oldestUnownedSeconds,
    spawnDisabled,
  };
}
