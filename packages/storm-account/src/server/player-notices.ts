import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Notice } from "#account/contract.ts";
import type { Identity, IdentityKind } from "./identity.ts";

/** What the game must tell players about their accounts. Callers own the transaction. */
export class PlayerNotices {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * Tells the account's player what they now share an account with. `added` is
   * what just arrived. If that is the player, everything else is news to them.
   */
  added(all: Identity[], added: Identity[], now: number): void {
    const arrived = added.some(({ kind }) => kind === "minecraft");
    const news = arrived
      ? all.filter(({ kind }) => added.every((entry) => entry.kind !== kind))
      : added;
    for (const { kind } of news) this.#add(all, "added", kind, now);
  }

  /** `held` is what the account had before. */
  removed(held: Identity[], kind: IdentityKind, now: number): void {
    this.#add(held, "removed", kind, now);
  }

  /** Notices waiting for players, oldest first, after the one named. */
  waiting(after: string | undefined): Notice[] | null {
    const from =
      after === undefined
        ? { seq: 0 }
        : this.#db
            .query("SELECT seq FROM player_notices WHERE id = ?")
            .get(after);
    if (from === null) return null;
    return z.array(Notice).parse(
      this.#db
        .query(
          `SELECT id, player_id AS playerId, action, kind, at FROM player_notices
           WHERE seq > ? ORDER BY seq LIMIT 50`,
        )
        .all(z.object({ seq: z.int() }).parse(from).seq),
    );
  }

  /** Forgets a notice its player has seen. Repeating it is harmless. */
  seen(id: string): void {
    this.#db.run("DELETE FROM player_notices WHERE id = ?", [id]);
  }

  /** Does nothing for an account without a player. */
  #add(
    account: Identity[],
    action: "added" | "removed",
    kind: IdentityKind,
    now: number,
  ): void {
    const player = account.find((entry) => entry.kind === "minecraft");
    if (player === undefined) return;
    this.#db.run(
      "INSERT INTO player_notices (id, player_id, action, kind, at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), player.subject, action, kind, now],
    );
  }
}
