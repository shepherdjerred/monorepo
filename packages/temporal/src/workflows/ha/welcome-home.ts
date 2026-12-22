import { log, patched, sleep, upsertMemo } from "@temporalio/workflow";
import {
  anyoneHome,
  callServiceUnchecked,
  getEntitiesInDomain,
  getEntityStateUnchecked,
  getRecentChristmasPlaylists,
  isChristmasTreeEnabled,
  sendNotification,
  shouldStopVacuum,
  VACUUMS,
} from "./util.ts";
import { tryOptionalMediaPlayerService } from "./media-player.ts";
import { losAngelesHour } from "./climate-policy.ts";
import { planChristmasArrivalMusic } from "./christmas-music-policy.ts";
import {
  CHRISTMAS_ARRIVAL_END_HOUR,
  CHRISTMAS_ARRIVAL_START_HOUR,
  CHRISTMAS_ARRIVAL_VOLUME,
  CHRISTMAS_PLAYLIST_MEMO_KEY,
} from "#shared/infra/christmas-music.ts";
import {
  roomAdaptiveGroups,
  TV_ENTERTAINMENT_SENSOR,
} from "#shared/infra/hue-lighting.ts";
import { PRESENCE_COOLDOWN_SECONDS } from "#shared/infra/presence.ts";

export const WELCOME_CHRISTMAS_MUSIC_PATCH = "welcome-home-christmas-music-v1";
export const WELCOME_ADAPTIVE_LIGHTS_PATCH = "welcome-home-adaptive-lights-v1";

const LIVING_ROOM_SCENE = "scene.living_room_bright" as const;
const ENTRYWAY_LIGHT = "switch.light_2" as const;
const FRONT_DOOR_LIGHT = "switch.light" as const;
const SUN = "sun.sun" as const;
const UNAVAILABLE_STATES = new Set(["unavailable", "unknown"]);

async function turnOnLivingRoomAdaptiveLights(): Promise<void> {
  const [tvSyncState, lightStates] = await Promise.all([
    getEntityStateUnchecked(TV_ENTERTAINMENT_SENSOR),
    getEntitiesInDomain("light"),
  ]);
  const hueSyncActive = tvSyncState.state === "on";
  const availableLightIds = new Set(
    lightStates
      .filter(
        (light) => !UNAVAILABLE_STATES.has(light.state.trim().toLowerCase()),
      )
      .map((light) => light.entity_id),
  );

  for (const group of roomAdaptiveGroups("living_room", hueSyncActive)) {
    const entityIds = group.lights.filter((light) =>
      availableLightIds.has(light),
    );
    if (entityIds.length === 0) continue;
    await callServiceUnchecked("adaptive_lighting", "set_manual_control", {
      entity_id: group.adaptiveSwitch,
      lights: entityIds,
      manual_control: false,
    });
    await callServiceUnchecked("adaptive_lighting", "apply", {
      entity_id: group.adaptiveSwitch,
      lights: entityIds,
      turn_on_lights: true,
      adapt_brightness: true,
      adapt_color: true,
      transition: 1,
    });
  }
}

async function playChristmasArrivalMusic(firstArrival: boolean): Promise<void> {
  if (!firstArrival) {
    log.info("Welcome-home Christmas music skipped", {
      reason: "not-first-arrival",
    });
    return;
  }
  if (!(await isChristmasTreeEnabled())) {
    log.info("Welcome-home Christmas music skipped", { reason: "disabled" });
    return;
  }
  const localHour = losAngelesHour(new Date(Date.now()));
  if (
    localHour < CHRISTMAS_ARRIVAL_START_HOUR ||
    localHour >= CHRISTMAS_ARRIVAL_END_HOUR
  ) {
    log.info("Welcome-home Christmas music skipped", { reason: "quiet-hours" });
    return;
  }

  const [mediaPlayers, recentPlaylistUrls] = await Promise.all([
    getEntitiesInDomain("media_player"),
    getRecentChristmasPlaylists(),
  ]);
  const plan = planChristmasArrivalMusic({
    firstArrival,
    enabled: true,
    localHour,
    mediaPlayers,
    recentPlaylistUrls,
    randomValue: Math.random(),
  });
  if (plan.kind === "skip") {
    log.info("Welcome-home Christmas music skipped", { reason: plan.reason });
    return;
  }

  const unjoinSet = new Set(plan.speakersToUnjoin);
  let unjoinedAny = false;
  for (const entityId of plan.speakersToUnjoin) {
    const ok = await tryOptionalMediaPlayerService(
      "unjoin",
      { entity_id: entityId },
      "welcome_home",
    );
    if (ok) unjoinedAny = true;
  }
  if (unjoinedAny) {
    await sleep("5 seconds");
  }

  const readySpeakers: string[] = [];
  for (const entityId of plan.speakers) {
    // Set quiet volume before joining/starting so no speaker blasts at an old level.
    const ok = await tryOptionalMediaPlayerService(
      "volume_set",
      {
        entity_id: entityId,
        volume_level: CHRISTMAS_ARRIVAL_VOLUME,
      },
      "welcome_home",
    );
    if (ok) {
      readySpeakers.push(entityId);
    } else if (unjoinSet.has(entityId)) {
      log.warn(
        "welcome_home: speaker became unavailable after unjoin; omitting from group",
        { entityId },
      );
    }
  }

  const [coordinator, ...followers] = readySpeakers;
  if (coordinator === undefined) {
    log.warn("Welcome-home Christmas music skipped: no speakers reachable");
    return;
  }

  await sleep("2 seconds");

  if (followers.length > 0) {
    await tryOptionalMediaPlayerService(
      "join",
      {
        entity_id: coordinator,
        group_members: followers,
      },
      "welcome_home",
    );
    await sleep("2 seconds");
  }

  const started = await tryOptionalMediaPlayerService(
    "play_media",
    {
      entity_id: coordinator,
      media: {
        media_content_id: plan.playlist.url,
        media_content_type: "music",
      },
      enqueue: "replace",
    },
    "welcome_home",
  );
  if (!started) return;

  upsertMemo({ [CHRISTMAS_PLAYLIST_MEMO_KEY]: plan.playlist.url });

  await tryOptionalMediaPlayerService(
    "shuffle_set",
    {
      entity_id: coordinator,
      shuffle: true,
    },
    "welcome_home",
  );
  log.info("Welcome-home Christmas music started", {
    playlist: plan.playlist.name,
    coordinator,
    speakerCount: readySpeakers.length,
    volume: CHRISTMAS_ARRIVAL_VOLUME,
  });
}

/**
 * Runs on every arrival (`not_home` → `home`), not just when the house was
 * empty. `firstArrival` is true when this person arrived to an otherwise-empty
 * house — only then do we send the welcome notification, dock the vacuums
 * (vacuums only run while the house is empty), and start seasonal Christmas
 * arrival music. Lights happen on every arrival even if someone else is
 * already home.
 */
export async function welcomeHome(firstArrival = true): Promise<void> {
  // HA presence routinely emits a brief home blip from a single bad reading;
  // wait and reconfirm before any side-effects.
  await sleep(PRESENCE_COOLDOWN_SECONDS * 1000);
  if (!(await anyoneHome())) {
    log.info("Welcome-home presence event debounced", {
      reason: "no-one-home",
      phase: "debounced",
    });
    return;
  }

  if (firstArrival) {
    await sendNotification(
      "Welcome Home",
      "Welcome back! Hope you had a great time.",
    );
  }

  // The front-door lock is owned by the debounced reconcileLock workflow, not
  // unlocked here — edge-triggered unlock/lock on raw presence flap caused the
  // door to cycle. This workflow handles the welcome notification, adaptive
  // living-room lighting, entry lights, vacuum docking, and seasonal music.
  await (patched(WELCOME_ADAPTIVE_LIGHTS_PATCH)
    ? turnOnLivingRoomAdaptiveLights()
    : callServiceUnchecked("scene", "turn_on", {
        entity_id: LIVING_ROOM_SCENE,
      }));

  const sun = await getEntityStateUnchecked(SUN);
  if (sun.state === "below_horizon") {
    await callServiceUnchecked("switch", "turn_on", {
      entity_id: ENTRYWAY_LIGHT,
    });
    await callServiceUnchecked("switch", "turn_on", {
      entity_id: FRONT_DOOR_LIGHT,
    });
  }

  if (firstArrival) {
    for (const vacuum of VACUUMS) {
      const state = await getEntityStateUnchecked(vacuum);
      if (shouldStopVacuum(state.state)) {
        await callServiceUnchecked("vacuum", "return_to_base", {
          entity_id: vacuum,
        });
      }
    }
  }

  if (patched(WELCOME_CHRISTMAS_MUSIC_PATCH)) {
    await playChristmasArrivalMusic(firstArrival);
  }
}
