/**
 * Which category a ledger reason belongs to. The reasons are written by The
 * Storm plugin; a few carry a player's or a shop's name, so only the category
 * ever leaves the server.
 */
import type { EconomyCategory } from "@shepherdjerred/storm-stats/shared/next/economy.ts";

/** The first rule that matches wins. */
const RULES: readonly (readonly [RegExp, EconomyCategory])[] = [
  [/^starting-balance$/u, "gifts"],
  [/^skill milestone:/u, "skills"],
  [/^(?:eco-(?:give|take|set) |grant\b|admin\b)/u, "staff"],
  [/^quests?:/u, "quests"],
  [/^seasonal /u, "events"],
  // Sales, their tax and refunds, and the fee for a new chest shop.
  [/^(?:refund:)?(?:shop|shops|chest|catalog):/u, "shops"],
  [/^arena:/u, "arena"],
  [/^(?:rwf|snd):/u, "snd"],
  [/^tracks?(?:-refund)?:/u, "tracks"],
  [/^(?:teleport:|rtp refund$)/u, "teleports"],
  [/^plot:/u, "plot-rent"],
  [/^town:/u, "town-fees"],
  [/^lock:/u, "locks"],
  [/^economy:crystal-rebalance$/u, "rebalance"],
];

/** A reason no rule knows is "misc", so every crystal is counted. */
export function economyCategory(reason: string): EconomyCategory {
  const text = reason.toLowerCase();
  return RULES.find(([pattern]) => pattern.test(text))?.[1] ?? "misc";
}
