import type { FleetTickReport, TickTrigger } from "./schemas.ts";

export function createFleetTickWorkflow(
  executeTick: (trigger: TickTrigger) => Promise<FleetTickReport>,
): (trigger: TickTrigger) => Promise<FleetTickReport> {
  return async (trigger) => executeTick(trigger);
}
