import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { Panel, type PanelProps } from "@shepherdjerred/storm-theme/react";
import {
  COVERAGE_API_PATH,
  CoverageResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/coverage.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatPacificDay } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** "Counted since Nov 3, 2026", or nothing while that isn't known. */
function CountedSince({ stream }: { readonly stream: string }): ReactNode {
  const { state } = useApiQuery(COVERAGE_API_PATH, CoverageResponseSchema);
  const since = Loaded.getOrElse(state, undefined)?.countedSince[stream];
  return since === undefined ? null : (
    <>Counted since {formatPacificDay(since)}</>
  );
}

/**
 * A panel that isn't there until it has something to show. Use it for data the
 * server may not have yet, so a new page has no empty boxes.
 *
 * `countedSince` names a stream of `stats_collection_coverage`; the panel then
 * says when counting began, unless `note` says something else.
 */
export function DataPanel({
  hasData,
  countedSince,
  note,
  ...panel
}: PanelProps & {
  readonly hasData: boolean;
  readonly countedSince?: string;
}): ReactNode {
  if (!hasData) return null;
  const began =
    countedSince === undefined ? undefined : (
      <CountedSince stream={countedSince} />
    );
  return <Panel {...panel} note={note ?? began} />;
}
