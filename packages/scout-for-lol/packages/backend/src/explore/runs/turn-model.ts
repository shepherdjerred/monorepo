import {
  coachRunSettings,
  type CoachRunSettings,
} from "#src/coach/execution-profile.ts";
import { exploreModel } from "#src/config/dynamic.ts";
import { EXPLORE_SOLO_MODEL } from "#src/configuration/explore-spend.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";

/**
 * The model, effort and limits a turn runs with. Chosen from what the
 * projected context carries, never from the client: an in-game turn pins the
 * shared in-game profile (`coach/execution-profile.ts`). The solo allowance is
 * small, so it only ever pays for the small model, whatever the turn asks for.
 */
export function exploreTurnSettings(
  turn: Pick<ExploreAgentParams, "coach" | "model" | "pool">,
): CoachRunSettings & { model: string } {
  const settings = coachRunSettings(turn.coach);
  return {
    ...settings,
    model:
      turn.pool === "solo"
        ? EXPLORE_SOLO_MODEL
        : (settings.model ?? turn.model ?? exploreModel()),
  };
}
