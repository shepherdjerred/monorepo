import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";

/**
 * Every design-audit fixture takes its match ids from its own block, so two
 * fixtures can never describe the same match by accident: the report lake
 * merges rows with one match id into one game, which once made the Home
 * streak's games look like games the viewer had played. `timeline` is shared
 * on purpose by the Player page's fixed ids and the Match fixtures' ten-player
 * games, which are the same four matches.
 */
export const AUDIT_MATCH_BLOCK_SIZE = 1_000_000;

export const AUDIT_MATCH_BLOCKS = {
  timeline: 9_200_000_000,
  history: 9_300_000_000,
  champion: 9_400_000_000,
  friends: 9_450_000_000,
  server: 9_460_000_000,
  playerPage: 9_470_000_000,
  home: 9_480_000_000,
  compare: 9_490_000_000,
  story: 9_500_000_000,
} as const;

export type AuditMatchBlock = keyof typeof AUDIT_MATCH_BLOCKS;

/** The `index`-th match id of a fixture's block. */
export function auditMatchId(
  block: AuditMatchBlock,
  index: number,
): RiotMatchId {
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= AUDIT_MATCH_BLOCK_SIZE
  ) {
    throw new Error(
      `Audit match index ${index.toString()} is outside its block`,
    );
  }
  return RiotMatchIdSchema.parse(
    `NA1_${(AUDIT_MATCH_BLOCKS[block] + index).toString()}`,
  );
}
