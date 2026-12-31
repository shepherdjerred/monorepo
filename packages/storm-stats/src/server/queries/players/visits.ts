/** A player's visits, without where they were spent. */
import type { SessionSummary } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { PlayerVisit } from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";

export function withoutPlace({
  primaryWorld: _world,
  primaryMode: _mode,
  ...visit
}: SessionSummary): PlayerVisit {
  return visit;
}
