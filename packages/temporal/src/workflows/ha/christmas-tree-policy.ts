import {
  CHRISTMAS_TREE_LIGHT_OFF_SETTLE_SECONDS,
  CHRISTMAS_TREE_SCENES,
  type ChristmasTreeScene,
  type ChristmasTreeTrigger,
} from "#shared/infra/christmas-tree.ts";
import { PRESENCE_COOLDOWN_SECONDS } from "#shared/infra/presence.ts";

export type ChristmasTreeTurnOnCommand =
  | {
      readonly kind: "turn_on_dynamic_scene";
      readonly scene: ChristmasTreeScene;
    }
  | { readonly kind: "turn_on_bright" };

export type ChristmasTreeCommand =
  | { readonly kind: "noop"; readonly reason: string }
  | { readonly kind: "turn_off" }
  | ChristmasTreeTurnOnCommand;

export type ChristmasTreeDecisionInput = {
  readonly occupied: boolean;
  readonly everyoneConfirmedAway: boolean;
  readonly lightState: string;
  readonly sceneLastActivated: Readonly<
    Partial<Record<ChristmasTreeScene, string>>
  >;
  readonly randomValue: number;
};

const UNAVAILABLE_STATES = new Set(["unavailable", "unknown"]);

const ALL_TURN_ON_COMMANDS: readonly ChristmasTreeTurnOnCommand[] = [
  ...CHRISTMAS_TREE_SCENES.map((scene): ChristmasTreeTurnOnCommand => ({
    kind: "turn_on_dynamic_scene",
    scene,
  })),
  { kind: "turn_on_bright" },
];

export function settleDelaySecondsForTrigger(
  trigger: ChristmasTreeTrigger,
): number {
  return trigger === "light_off"
    ? CHRISTMAS_TREE_LIGHT_OFF_SETTLE_SECONDS
    : PRESENCE_COOLDOWN_SECONDS;
}

function mostRecentlyActivatedScene(
  sceneLastActivated: Readonly<Partial<Record<ChristmasTreeScene, string>>>,
): ChristmasTreeScene | undefined {
  let latestScene: ChristmasTreeScene | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const scene of CHRISTMAS_TREE_SCENES) {
    const raw = sceneLastActivated[scene];
    if (raw === undefined) continue;
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) continue;
    if (parsed > latestMs) {
      latestMs = parsed;
      latestScene = scene;
    }
  }
  return latestScene;
}

/**
 * Pick the next Christmas tree look uniformly across the dynamic Hue scenes
 * and Bright warm white, excluding the most recently activated Hue scene when
 * one is known so consecutive scene turn-ons shuffle to a fresh look.
 */
export function pickNextChristmasTreeLook(
  sceneLastActivated: Readonly<Partial<Record<ChristmasTreeScene, string>>>,
  randomValue: number,
): ChristmasTreeTurnOnCommand {
  const previous = mostRecentlyActivatedScene(sceneLastActivated);
  const candidates =
    previous === undefined
      ? ALL_TURN_ON_COMMANDS
      : ALL_TURN_ON_COMMANDS.filter(
          (command) =>
            command.kind !== "turn_on_dynamic_scene" ||
            command.scene !== previous,
        );
  const bounded = Number.isFinite(randomValue)
    ? Math.min(Math.max(randomValue, 0), 1 - Number.EPSILON)
    : 0;
  const index = Math.floor(bounded * candidates.length);
  return candidates[index] ?? { kind: "turn_on_bright" };
}

/**
 * Desired command for the Christmas tree light.
 * - Occupied (home): keep on 24/7; if off, activate a shuffled Hue dynamic
 *   scene or Bright warm white.
 * - Confirmed away: turn off if currently on.
 * - Unavailable/unknown light (e.g. unplugged): no-op.
 */
export function desiredChristmasTreeCommand(
  input: ChristmasTreeDecisionInput,
): ChristmasTreeCommand {
  const {
    occupied,
    everyoneConfirmedAway,
    lightState,
    sceneLastActivated,
    randomValue,
  } = input;

  if (UNAVAILABLE_STATES.has(lightState.trim().toLowerCase())) {
    return { kind: "noop", reason: "light-unavailable" };
  }

  if (!occupied) {
    return everyoneConfirmedAway && lightState === "on"
      ? { kind: "turn_off" }
      : { kind: "noop", reason: "away-noop" };
  }

  if (lightState === "on") {
    return { kind: "noop", reason: "already-on" };
  }

  if (lightState === "off") {
    return pickNextChristmasTreeLook(sceneLastActivated, randomValue);
  }

  return { kind: "noop", reason: "unexpected-state" };
}
