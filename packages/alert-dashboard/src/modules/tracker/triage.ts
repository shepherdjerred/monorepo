import type { TabOption } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import type { TriageTeamQueue } from "./contract.ts";
import { trackerTrpcClient } from "./quick-create-dialog.tsx";

const TRIAGE_TEAMS = ["SJ", "AI"] as const;
const TRIAGE_ROWS = 20;

export type TeamFilter = "all" | (typeof TRIAGE_TEAMS)[number];

function queuesFor(
  queues: readonly TriageTeamQueue[],
  filter: TeamFilter,
): readonly TriageTeamQueue[] {
  return queues.filter(({ teamKey }) => filter === "all" || teamKey === filter);
}

function totalOf(queues: readonly TriageTeamQueue[]): number {
  return queues.reduce((sum, { total }) => sum + total, 0);
}

/**
 * Tracker's triage queue. Both teams are always read, so every tab's count is
 * that team's full total whichever tab is open; `issues` holds the first rows
 * and `total` how many there are for `filter`.
 */
export function useTriage(filter: TeamFilter) {
  const query = useQuery({
    queryKey: ["tracker-triage"],
    queryFn: () =>
      trackerTrpcClient.issues.triageQueue.query({
        teamKeys: [...TRIAGE_TEAMS],
        limit: TRIAGE_ROWS,
      }),
    retry: false,
  });
  // After a failed refetch the card replaces the rows with "unavailable", so
  // the last answer's counts must go too.
  const queues = query.isError ? undefined : query.data;
  const shown = queuesFor(queues ?? [], filter);
  const tabs = (["all", ...TRIAGE_TEAMS] as const).map(
    (value): TabOption<TeamFilter> => ({
      value,
      label: value === "all" ? "All" : value,
      // No count until Tracker has answered, rather than a wrong zero.
      ...(queues === undefined
        ? {}
        : { count: totalOf(queuesFor(queues, value)) }),
    }),
  );
  return {
    query,
    issues: shown.flatMap(({ items }) => items).slice(0, TRIAGE_ROWS),
    total: totalOf(shown),
    tabs,
  };
}
