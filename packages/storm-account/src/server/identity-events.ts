import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Identity } from "./identity.ts";

/** A change to an account's sign-in methods. It never says which Discord user. */
const SignInChange = z.object({
  id: z.int(),
  at: z.int(),
  action: z.enum(["link", "unlink", "merge"]),
  kind: z.enum(["minecraft", "discord", "forum"]),
});
export type SignInChange = z.infer<typeof SignInChange>;

/** The lasting record of links, unlinks and merges. Callers own the transaction. */
export class IdentityEvents {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  record(
    event: {
      action: "link" | "unlink" | "merge";
      accountId: string;
      fromAccountId?: string;
    },
    identity: Identity,
    now: number,
  ): void {
    this.#db.run(
      "INSERT INTO identity_events (at, action, account_id, from_account_id, kind, subject) VALUES (?, ?, ?, ?, ?, ?)",
      [
        now,
        event.action,
        event.accountId,
        event.fromAccountId ?? null,
        identity.kind,
        identity.subject,
      ],
    );
  }

  /**
   * The latest changes to the account and to those merged into it, newest
   * first. A merge must not hide what happened before it.
   */
  recent(accountId: string): SignInChange[] {
    return z.array(SignInChange).parse(
      this.#db
        .query(
          `WITH RECURSIVE held(id) AS (
             SELECT ?
             UNION
             SELECT e.from_account_id FROM identity_events e
             JOIN held ON e.account_id = held.id WHERE e.action = 'merge'
           )
           SELECT id, at, action, kind FROM identity_events
           WHERE account_id IN (SELECT id FROM held)
           ORDER BY id DESC LIMIT 10`,
        )
        .all(accountId),
    );
  }
}
