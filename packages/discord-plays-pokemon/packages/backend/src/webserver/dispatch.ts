// Executes an interactive web command under the same limits as Discord chat.
import type { InputResultResponse } from "@discord-plays-pokemon/common";
import type { DiscordUser } from "@shepherdjerred/discord-plays-core/auth/protocol.ts";
import type { RuntimeConfig as Config } from "#src/config/schema.ts";
import { enqueueCommand } from "#src/emulator/command-sink.ts";
import { parseChord, type Chord } from "#src/game/command/chord.ts";
import {
  effectiveChordDelay,
  executeInteractiveChord,
} from "#src/game/command/chord-executor.ts";
import { isValid } from "#src/game/command/chord-validator.ts";
import type { InputLog } from "#src/game/input-log.ts";
import type { ActiveSessionRuntime } from "#src/lifecycle/pokemon-driver.ts";
import type { PlayPolicy } from "./play-policy.ts";

/** The slice of the game driver the page's requests touch. */
export type DispatchDriver = {
  getActiveRuntime: () => Pick<
    ActiveSessionRuntime,
    "emulator" | "timing"
  > | null;
  readonly inputLog: InputLog;
};

export type DispatchDeps = {
  readonly driver: DispatchDriver;
  readonly config: Config;
  readonly policy: PlayPolicy;
};

/** Shared command boundary for the Arcade game module. */
export async function runInteractiveCommand(
  text: string,
  user: DiscordUser | undefined,
  deps: Pick<DispatchDeps, "driver" | "config" | "policy">,
): Promise<InputResultResponse["value"]> {
  const command = text.trim();

  const blocker = deps.policy.blockerFor(user);
  if (blocker !== null) {
    return { accepted: false, command, reason: blocker };
  }
  if (user === undefined)
    throw new Error("play policy admitted an unsigned player");

  const active = deps.driver.getActiveRuntime();
  if (active === null) {
    return { accepted: false, command, reason: "no-session" };
  }

  let chord: Chord | undefined;
  try {
    chord = parseChord(command);
  } catch {
    chord = undefined;
  }
  const limits = deps.config.game.commands;
  if (
    chord === undefined ||
    !isValid(chord, {
      maxCommands: limits.chord.max_commands,
      maxTotal: limits.chord.max_total,
      maxQuantityPerAction: limits.max_quantity_per_action,
    })
  ) {
    return { accepted: false, command, reason: "invalid" };
  }

  const accepted = await executeInteractiveChord(
    chord,
    (commandInput) =>
      enqueueCommand(active.emulator, commandInput, active.timing),
    effectiveChordDelay(
      limits.chord.delay,
      limits.delay_between_actions_in_milliseconds,
    ),
  );
  if (!accepted) {
    return { accepted: false, command, reason: "goal-mode" };
  }
  if (deps.driver.getActiveRuntime() !== active) {
    return { accepted: false, command, reason: "no-session" };
  }
  deps.driver.inputLog.record({ user: user.name, source: "web", command });
  return { accepted: true, command };
}
