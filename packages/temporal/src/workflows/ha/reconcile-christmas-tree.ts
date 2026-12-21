import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  defineSignal,
  log,
  setHandler,
} from "@temporalio/workflow";
import {
  CHRISTMAS_TREE_BRIGHT_PRESET,
  CHRISTMAS_TREE_LIGHT,
  CHRISTMAS_TREE_SCENES,
  CHRISTMAS_TREE_TRIGGER_SIGNAL,
  type ChristmasTreeScene,
  type ChristmasTreeTrigger,
} from "#shared/infra/christmas-tree.ts";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import { householdResidents, isConfirmedAway } from "#shared/infra/presence.ts";
import {
  desiredChristmasTreeCommand,
  settleDelaySecondsForTrigger,
} from "./christmas-tree-policy.ts";
import {
  callServiceUnchecked,
  getEntityStateUnchecked,
  isChristmasTreeEnabled,
  setOutcome,
} from "./util.ts";

/**
 * Sent on presence edges, event-bridge startup/reconnect, and when the
 * Christmas tree light turns off. Each signal extends the settle deadline.
 */
export const christmasTreeTrigger = defineSignal<[ChristmasTreeTrigger]>(
  CHRISTMAS_TREE_TRIGGER_SIGNAL,
);

function isMissingEntityFailure(error: unknown): boolean {
  if (!(error instanceof ActivityFailure)) return false;
  const cause = error.cause;
  return (
    cause instanceof ApplicationFailure &&
    cause.type === HA_ENTITY_NOT_FOUND_ERROR_TYPE
  );
}

async function readLightStateOrMissing(): Promise<string> {
  try {
    const state = await getEntityStateUnchecked(CHRISTMAS_TREE_LIGHT);
    return state.state;
  } catch (error: unknown) {
    if (isMissingEntityFailure(error)) return "unavailable";
    throw error;
  }
}

async function readSceneLastActivated(): Promise<
  Partial<Record<ChristmasTreeScene, string>>
> {
  const entries = await Promise.all(
    CHRISTMAS_TREE_SCENES.map(async (scene) => {
      try {
        const state = await getEntityStateUnchecked(scene);
        return [scene, state.state] as const;
      } catch (error: unknown) {
        if (isMissingEntityFailure(error)) return [scene, undefined] as const;
        throw error;
      }
    }),
  );
  const result: Partial<Record<ChristmasTreeScene, string>> = {};
  for (const [scene, value] of entries) {
    if (value !== undefined) result[scene] = value;
  }
  return result;
}

async function applyChristmasTree(): Promise<void> {
  if (!(await isChristmasTreeEnabled())) {
    log.info("reconcileChristmasTree: disabled by feature flag");
    await setOutcome("skipped", "disabled");
    return;
  }

  const people = await Promise.all(
    householdResidents(true).map((person) => getEntityStateUnchecked(person)),
  );
  const occupied = people.some((person) => person.state === "home");
  const everyoneConfirmedAway = people.every((person) =>
    isConfirmedAway(person.state),
  );
  const lightState = await readLightStateOrMissing();
  const sceneLastActivated =
    occupied && lightState === "off" ? await readSceneLastActivated() : {};

  const command = desiredChristmasTreeCommand({
    occupied,
    everyoneConfirmedAway,
    lightState,
    sceneLastActivated,
    randomValue: Math.random(),
  });

  if (command.kind === "noop") {
    await setOutcome("skipped", command.reason);
    return;
  }

  if (command.kind === "turn_off") {
    await callServiceUnchecked("light", "turn_off", {
      entity_id: CHRISTMAS_TREE_LIGHT,
    });
    log.info("reconcileChristmasTree: turned off Christmas tree (away)");
    await setOutcome("executed", "turned-off");
    return;
  }

  if (command.kind === "turn_on_bright") {
    await callServiceUnchecked("light", "turn_on", {
      entity_id: CHRISTMAS_TREE_LIGHT,
      ...CHRISTMAS_TREE_BRIGHT_PRESET,
    });
    log.info("reconcileChristmasTree: turned on Christmas tree (bright)");
    await setOutcome("executed", "turned-on-bright");
    return;
  }

  await callServiceUnchecked("hue", "activate_scene", {
    entity_id: command.scene,
    dynamic: true,
  });
  log.info(
    "reconcileChristmasTree: activated dynamic shuffled Christmas tree scene",
    { scene: command.scene },
  );
  await setOutcome("executed", "turned-on-dynamic-scene");
}

/**
 * Singleton reconciler for the seasonal Christmas tree light. Keeps the tree
 * lit 24/7 while occupied (restoring with a shuffled Hue dynamic scene or
 * Bright warm white shortly after Living Room lights turn it off) and turns
 * it off when confirmed away.
 */
export async function reconcileChristmasTree(): Promise<void> {
  let edges = 0;
  let deadlineMs = 0;
  setHandler(christmasTreeTrigger, (trigger) => {
    edges += 1;
    const candidateDeadline =
      Date.now() + settleDelaySecondsForTrigger(trigger) * 1000;
    if (candidateDeadline > deadlineMs) {
      deadlineMs = candidateDeadline;
    }
  });

  for (;;) {
    let seen = edges;
    for (;;) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) break;
      if (await condition(() => edges !== seen, remainingMs)) {
        seen = edges;
      }
    }

    await applyChristmasTree();

    if (edges !== seen) continue;
    return;
  }
}
