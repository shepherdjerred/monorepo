import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  activityGroupLabel,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { PlayersRouteQuery } from "@shepherdjerred/storm-stats/client/router.ts";

function activeFilterLabels(query: PlayersRouteQuery): readonly string[] {
  const labels: string[] = [];
  if (query.q.length > 0) {
    labels.push("Player search");
  }
  if (query.group !== "all") {
    labels.push(`Activity group: ${activityGroupLabel(query.group)}`);
  }
  if (query.platform !== "all") {
    labels.push(`Platform: ${formatPlatform(query.platform)}`);
  }
  return labels;
}

export function PlayersEmptyState({
  query,
}: {
  readonly query: PlayersRouteQuery;
}) {
  const filters = activeFilterLabels(query);
  if (filters.length === 0) {
    return (
      <p className="block-message players-empty">
        No players have joined The Storm yet.
      </p>
    );
  }
  return (
    <div className="block-message players-empty">
      <p>No players match these filters:</p>
      <ul className="players-empty-filters">
        {filters.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <p>
        <SpaLink href="/players" className="btn">
          Clear filters
        </SpaLink>
      </p>
    </div>
  );
}
