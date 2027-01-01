import type { Database } from "bun:sqlite";
import type { z } from "zod";
import type { RwfKillsEventSchema } from "@shepherdjerred/storm-stats/shared/ingest-details.ts";
import {
  excluded,
  observe,
} from "@shepherdjerred/storm-stats/server/ingest/insights.ts";
import { wasReset } from "./player-reset.ts";

/** A kill needs both sides, so it goes when either player is excluded or was reset. */
export function applyRwfKills(
  db: Database,
  event: z.infer<typeof RwfKillsEventSchema>,
): void {
  const add = db.query(
    `INSERT INTO rwf_kills
       (match_id, sequence, occurred_at, killer_kind, killer_uuid, victim_uuid, killer_kit, cause)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(match_id, sequence) DO NOTHING`,
  );
  for (const kill of event.kills) {
    const killer = kill.killer?.playerUuid ?? null;
    const victim = kill.victim.playerUuid;
    // A read during a reset can still hold old kills, so go by their own time.
    const hidden = [killer, victim].some(
      (uuid) =>
        uuid !== null && (excluded(uuid) || wasReset(db, uuid, kill.at)),
    );
    if (hidden) {
      continue;
    }
    const kind =
      kill.killer === null ? "none" : killer === null ? "bot" : "player";
    add.run(
      kill.matchId,
      kill.sequence,
      kill.at,
      kind,
      killer,
      victim,
      kill.killerKit,
      kill.cause,
    );
    observe(db, "rwf_kills", kill.at, event.occurredAt);
  }
}
