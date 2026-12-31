import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { ServerHealthDetail } from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { MIN_PEOPLE_FOR_PLACES } from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";

/** A reading as `viewer` may see it, with `online` players at that moment. */
export function visibleDetail(
  detail: ServerHealthDetail,
  online: number,
  viewer: ViewerRole,
): ServerHealthDetail {
  if (viewer === "staff" || online >= MIN_PEOPLE_FOR_PLACES) return detail;
  const { activeRwfMatches: _rwf, activeArenaRuns: _arena, ...rest } = detail;
  // No world's row at all: its chunks or mobs would say where a player is.
  return { ...rest, worlds: [] };
}
