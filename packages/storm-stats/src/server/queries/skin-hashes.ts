import type { Database } from "bun:sqlite";

/**
 * Resolves a player UUID to the Mojang skin texture hash last reported for
 * them, or null when none is known (the site then draws its generated avatar).
 * Every response row that carries a player UUID gets its `skinHash` from here,
 * so there is exactly one place that decides what "has a skin" means.
 */
export type SkinHashLookup = (uuid: string | null) => string | null;

/** One indexed scan per request; the players table is a few thousand rows. */
export function loadSkinHashLookup(db: Database): SkinHashLookup {
  const rows = db
    .query<{ uuid: string; skin_texture_hash: string }, []>(
      "SELECT uuid, skin_texture_hash FROM players WHERE skin_texture_hash IS NOT NULL",
    )
    .all();
  const byUuid = new Map(rows.map((r) => [r.uuid, r.skin_texture_hash]));
  return (uuid) => (uuid === null ? null : (byUuid.get(uuid) ?? null));
}
