import type { AgentLinkSummary, ListAgentsOutput } from "#shared/contract.ts";
import type {
  RuntimeWorkerPlatform,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import type {
  DispatchAgentsPort,
  DispatchAssignmentsPort,
  StoredAssignment,
} from "#domain/dispatch/ports.ts";

const DARWIN_PATTERN = /\b(?:macos|darwin|ios|xcode|swift|apple)\b/iu;
const WIN32_PATTERN = /\b(?:windows|win32|wsl|powershell)\b/iu;
const PR_NUMBER_PATTERN = /(?:#|\/pull\/)(\d+)$/u;

export function inferRequiredPlatform(
  assignment: StoredAssignment,
): RuntimeWorkerPlatform | null {
  const labels = assignment.issueLabels.join(" ");
  if (DARWIN_PATTERN.test(labels)) return "darwin";
  if (WIN32_PATTERN.test(labels)) return "win32";
  return null;
}

function normalizeSessionId(workerId: string, ref: string): string {
  const prefix = `${workerId}/`;
  return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
}

function probeHasSession(
  probe: WorkerProbeResult,
  workerId: string,
  sessionRef: string,
): boolean {
  const expected = normalizeSessionId(workerId, sessionRef);
  return probe.liveSessions.some(
    (session) =>
      session.sessionRef === sessionRef ||
      normalizeSessionId(workerId, session.sessionRef) === expected,
  );
}

function parsePrNumber(link: AgentLinkSummary): number | null {
  const candidate = link.url ?? link.refId;
  const match = PR_NUMBER_PATTERN.exec(candidate);
  if (match === null) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function findPrLinkForAssignment(
  assignment: StoredAssignment,
  agentsList: ListAgentsOutput | null,
): { readonly prUrl: string | null; readonly prNumber: number | null } | null {
  if (assignment.prUrl !== null || assignment.prNumber !== null) {
    return { prUrl: assignment.prUrl, prNumber: assignment.prNumber };
  }
  if (agentsList === null) return null;

  const expectedTerminal =
    assignment.workerMachine !== null && assignment.sessionRef !== null
      ? normalizeSessionId(assignment.workerMachine, assignment.sessionRef)
      : null;

  for (const agent of agentsList.items) {
    const links = agentsList.topLinksByKey[agent.key] ?? [];
    const matchesIssue =
      links.some(
        (link) =>
          link.kind === "tracker_issue" &&
          link.refId === assignment.issueIdentifier,
      ) || agent.metadata["herdrIssue"] === assignment.issueIdentifier;
    const matchesTerminal =
      expectedTerminal !== null && agent.hcTerminal === expectedTerminal;

    if (!matchesIssue && !matchesTerminal) continue;

    const prLink = links.find((link) => link.kind === "pr");
    if (prLink !== undefined) {
      return {
        prUrl: prLink.url ?? null,
        prNumber: parsePrNumber(prLink),
      };
    }
  }
  return null;
}

async function loadAgentsListSafe(
  agents: DispatchAgentsPort,
): Promise<ListAgentsOutput | null> {
  try {
    return await agents.listAgents({ limit: 100 });
  } catch {
    return null;
  }
}

export async function reconcileRunningAssignments(params: {
  readonly activeAssignments: StoredAssignment[];
  readonly probesByMachine: ReadonlyMap<string, WorkerProbeResult>;
  readonly assignments: DispatchAssignmentsPort;
  readonly agents: DispatchAgentsPort;
  readonly now: Date;
}): Promise<number> {
  const candidates = params.activeAssignments.filter((assignment) => {
    if (
      assignment.status !== "running" &&
      assignment.status !== "needs_human"
    ) {
      return false;
    }
    if (assignment.workerMachine === null || assignment.sessionRef === null) {
      return false;
    }
    const probe = params.probesByMachine.get(assignment.workerMachine);
    if (probe === undefined || !probe.reachable) return false;
    return !probeHasSession(
      probe,
      assignment.workerMachine,
      assignment.sessionRef,
    );
  });

  if (candidates.length === 0) return 0;

  const agentsList = await loadAgentsListSafe(params.agents);
  let reconciled = 0;

  for (const assignment of candidates) {
    const pr = findPrLinkForAssignment(assignment, agentsList);
    const updated =
      pr === null
        ? await params.assignments.update(
            assignment.id,
            {
              expectedStatus: assignment.status,
              status: "failed",
              lastError: "Agent session disappeared before opening a PR",
              completedAt: params.now,
            },
            params.now,
          )
        : await params.assignments.update(
            assignment.id,
            {
              expectedStatus: assignment.status,
              status: "pr_ready",
              prUrl: pr.prUrl,
              prNumber: pr.prNumber,
              lastError: null,
            },
            params.now,
          );

    if (updated !== null) {
      const idx = params.activeAssignments.findIndex(
        (item) => item.id === assignment.id,
      );
      if (idx !== -1) params.activeAssignments[idx] = updated;
      reconciled += 1;
    }
  }

  return reconciled;
}
