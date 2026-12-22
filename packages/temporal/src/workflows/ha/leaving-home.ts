import { deprecatePatch, log, patched, sleep } from "@temporalio/workflow";
import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  callServiceUnchecked,
  everyoneAway,
  getEntitiesInDomain,
  matchExact,
  sendNotification,
  startEligibleVacuums,
  verifyState,
  verifyVacuumStartHistory,
  setOutcome,
} from "./util.ts";
import { tryOptionalMediaPlayerService } from "./media-player.ts";
import { PRESENCE_COOLDOWN_SECONDS } from "#shared/infra/presence.ts";

export const LEAVE_PAUSE_MEDIA_PATCH = "leaving-home-pause-media-v1";

/**
 * Selects playing `media_player` entity IDs to pause on departure. For grouped
 * Sonos speakers (`group_members` lists the coordinator first), pauses only the
 * coordinator when it is also playing to avoid redundant follower calls.
 */
export function selectMediaPlayersToPause(
  players: readonly EntityState[],
): string[] {
  const playing = players.filter((player) => player.state === "playing");
  const playingIds = new Set(playing.map((player) => player.entity_id));
  const targets: string[] = [];

  for (const player of playing) {
    const groupMembers = player.attributes["group_members"];
    const coordinator =
      Array.isArray(groupMembers) && typeof groupMembers[0] === "string"
        ? groupMembers[0]
        : undefined;
    if (
      coordinator !== undefined &&
      coordinator !== player.entity_id &&
      playingIds.has(coordinator)
    ) {
      continue;
    }
    targets.push(player.entity_id);
  }
  return targets;
}

async function pausePlayingMediaPlayers(): Promise<void> {
  const players = await getEntitiesInDomain("media_player");
  const targets = selectMediaPlayersToPause(players);
  for (const entityId of targets) {
    await tryOptionalMediaPlayerService(
      "media_pause",
      { entity_id: entityId },
      "leaving_home",
    );
  }
}

export async function leavingHome(): Promise<void> {
  // HA presence routinely emits a brief not_home blip while the user is
  // stationary; wait and reconfirm before any side-effects.
  await sleep(PRESENCE_COOLDOWN_SECONDS * 1000);
  if (!(await everyoneAway())) {
    log.info("Leaving-home presence event debounced", {
      reason: "someone-still-home",
      phase: "debounced",
    });
    return;
  }

  await sendNotification(
    "Leaving Home",
    "Goodbye! The vacuums will start cleaning soon.",
  );

  if (patched(LEAVE_PAUSE_MEDIA_PATCH)) {
    await pausePlayingMediaPlayers();
  }

  // The front-door lock is owned by the debounced reconcileLock workflow, not
  // locked here — edge-triggered lock/unlock on raw presence flap caused the
  // door to cycle. This workflow handles media playback, lights, and vacuums.
  const lights = await getEntitiesInDomain("light");
  for (const light of lights) {
    // entity_id from getEntitiesInDomain is a runtime-filtered plain string —
    // use the untyped escape hatch since TS can't prove the literal.
    await callServiceUnchecked("light", "turn_off", {
      entity_id: light.entity_id,
    });
  }
  for (const light of lights) {
    await verifyState(light.entity_id, matchExact("off"), {
      delaySeconds: 10,
      retries: 0,
      retryDelaySeconds: 30,
    });
  }

  deprecatePatch("vacuum-start-history-v1");
  const { started, requestedAt } = await startEligibleVacuums();
  // Verify concurrently so the fleet's sleep budget stays ~one unit's worth
  // rather than summing sequentially across all floors.
  const options = {
    delaySeconds: 5 * 60,
    retries: 3,
    retryDelaySeconds: 60,
  };
  const interrupted = await verifyVacuumStartHistory(
    started,
    requestedAt,
    options,
  );
  if (interrupted) await setOutcome("interrupted", "commanded-return");
}
