import { applyHomeClimate } from "./climate-apply.ts";

/**
 * Clock fire for the occupied climate policy: midnight setback, 07:00 day
 * start, 08:00 re-assert, and noon office start. Presence edges use
 * reconcileClimate. This run covers the house when nobody crosses a geofence.
 */
export async function applyClimateSchedule(room?: "office"): Promise<void> {
  await applyHomeClimate(room);
}
