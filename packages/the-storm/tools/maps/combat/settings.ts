import type { Bot } from "mineflayer";
import { eventually } from "#e2e/harness/rwf-match.ts";
import { AuthoredCombatHost } from "./wire.ts";
import type { z } from "zod";
import type { RwfFeature } from "#e2e/harness/brain/flags.ts";
import { setRwfFeatures } from "#e2e/harness/fake-brain.ts";

type Host = z.infer<typeof AuthoredCombatHost>;

/** Enables the public host/voting flow in this disposable producer before its first lobby. */
export async function configureHostFeatures(port: number) {
  const enabled: RwfFeature[] = [
    "the-storm-snd-match-flow-enabled",
    "the-storm-snd-host-settings-enabled",
    "the-storm-snd-candidate-visits-enabled",
  ];
  const previous = await setRwfFeatures(port, enabled);
  return {
    source: "private-flags-test-double",
    previous,
    enabled,
    appliesBeforeBoot: true,
  };
}

/** Rejects next-round edits: the proof must select the current roster's difficulty. */
export function requireEditableHost(host: Host, human: string) {
  if (!host.enabled || host.host !== human || host.locked)
    throw new Error(
      "Original human must own the unlocked ordinary host settings",
    );
}

/** The host menu's cycle from the Hard default back around to Hard. */
const HARD_CYCLE = ["EXPERT", "MASTER", "EASY", "NORMAL", "HARD"] as const;

/**
 * Uses the same public inventory command and clicks as a player, cycling every tier once from the
 * Hard default back to Hard. Never mutates bot state.
 */
export async function selectHardHost(
  player: Bot,
  read: () => Promise<unknown>,
) {
  let initial: Host | undefined;
  await eventually(
    "original joined human owns the ordinary lobby",
    async () => {
      const value = AuthoredCombatHost.parse(await read());
      if (value.host === player.player.uuid) {
        initial = value;
        return true;
      }
      return false;
    },
  );
  if (initial === undefined) throw new Error("Original host was not observed");
  const original = initial;
  requireEditableHost(original, player.player.uuid);
  if (
    original.selectedDifficulty !== "HARD" ||
    original.currentDifficulty !== "HARD"
  )
    throw new Error("Private ordinary lobby must retain the Hard host default");
  player.chat("/snd options");
  let selected: Host | undefined;
  let clicked: number | undefined;
  for (const tier of HARD_CYCLE) {
    // Each click reopens the menu; wait for the reopened window before clicking it.
    await eventually("public Match settings inventory", () => {
      const window = player.currentWindow;
      return Promise.resolve(
        window !== null &&
          window.id !== clicked &&
          JSON.stringify(window.title).includes("Match settings") &&
          window.slots[15]?.name === "iron_sword",
      );
    });
    clicked = player.currentWindow?.id;
    await player.clickWindow(15, 0, 0);
    await eventually(
      `public host ${tier} selection applies before roster freeze`,
      async () => {
        const value = AuthoredCombatHost.parse(await read());
        requireEditableHost(value, player.player.uuid);
        if (value.match !== original.match)
          throw new Error("Original host selection crossed a match boundary");
        if (
          value.selectedDifficulty === tier &&
          value.currentDifficulty === tier
        ) {
          selected = value;
          return true;
        }
        return false;
      },
    );
  }
  if (selected?.selectedDifficulty !== "HARD")
    throw new Error("Hard host selection was not observed");
  if (player.currentWindow !== null)
    await player.closeWindow(player.currentWindow);
  return {
    source: "public-host-settings-inventory",
    command: "/snd options",
    clickedSlot: 15,
    cycle: [...HARD_CYCLE],
    initial,
    selected,
    demonstration: false,
  };
}
