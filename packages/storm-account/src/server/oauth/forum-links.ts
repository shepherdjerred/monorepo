import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Accounts } from "#account/server/accounts.ts";
import { sessionToken } from "#account/server/auth.ts";
import { prune } from "#account/server/retention.ts";
import type { Sessions } from "#account/server/sessions.ts";
import type { ForumLinkReport } from "#account/server/trips/forum.ts";

const Row = z.object({ id: z.string() });

/** What became of a report. Everything but the first two is refused. */
export type ReportOutcome =
  | "linked"
  | "already-linked"
  /** No account has this ID now. It may have had it before an unlink. */
  | "unknown-subject"
  /** The account has a different forum user. */
  | "other-forum-user"
  /** Another account has this forum user. They are never merged like this. */
  | "other-account"
  /** Nobody proved for this trip that the account is theirs. */
  | "not-proven"
  | "used";

/** Long enough to join the forum, or to type a password there. */
const PERMIT_SECONDS = 30 * 60;
const MAX_PERMITS = 1000;

/**
 * The ID that stands for an account on the forum, and the forum's word on which
 * forum user it belongs to there.
 *
 * The ID is random. `Accounts` deletes it when an identity leaves the account and
 * when accounts merge, so the one the forum kept then matches nobody. Otherwise
 * it would still sign in the member it was linked to before.
 */
export class ForumLinks {
  readonly #db: Database;
  readonly #sessions: Sessions;
  readonly #accounts: Accounts;
  /**
   * Which accounts may get their first forum user, by ID on the forum. In memory,
   * so a restart means trying again. That relies on there being one replica.
   */
  readonly #permits = new Map<string, { session: string; expiresAt: number }>();

  constructor(db: Database, sessions: Sessions, accounts: Accounts) {
    this.#db = db;
    this.#sessions = sessions;
    this.#accounts = accounts;
  }

  /** The account's current ID, made when it is first asked for. */
  subjectOf(accountId: string, now: number): string {
    return this.#db
      .transaction(() => {
        const row = this.#db
          .query(
            "SELECT subject AS id FROM forum_subjects WHERE account_id = ?",
          )
          .get(accountId);
        if (row !== null) return Row.parse(row).id;
        const subject = sessionToken();
        this.#db.run(
          "INSERT INTO forum_subjects (account_id, subject, created_at) VALUES (?, ?, ?)",
          [accountId, subject, now],
        );
        return subject;
      })
      .immediate();
  }

  /**
   * Lets the forum report one link for this ID. Only for a trip whose owner proved
   * the account with Minecraft or Discord: a stolen session must not be enough to
   * give the account a forum user, who could then sign in to it.
   */
  permit(subject: string, session: string, now: number): void {
    for (const [other, { expiresAt }] of this.#permits) {
      if (expiresAt > now && this.#permits.size < MAX_PERMITS) break;
      this.#permits.delete(other);
    }
    this.#permits.delete(subject);
    this.#permits.set(subject, { session, expiresAt: now + PERMIT_SECONDS });
  }

  /** The session that proved the account, if it still may get a forum user. */
  #provenBy(subject: string, accountId: string, now: number): string | null {
    const permit = this.#permits.get(subject);
    return permit !== undefined &&
      permit.expiresAt > now &&
      // Signing out takes it back.
      this.#sessions.live(permit.session, now)?.accountId === accountId
      ? permit.session
      : null;
  }

  /**
   * Records the forum user the forum linked to an account. The caller has checked
   * the signature and times. The same link again succeeds, because the forum
   * repeats a report it had no answer to.
   *
   * It ends the account's sessions, as other links do, except the one that proved
   * the account. Each could otherwise continue to the forum as that member.
   */
  record(
    { subject, identity, nonce, expiresAt }: ForumLinkReport,
    now: number,
  ): ReportOutcome {
    return this.#db
      .transaction((): ReportOutcome => {
        prune(this.#db, now);
        const row = this.#db
          .query(
            "SELECT account_id AS id FROM forum_subjects WHERE subject = ?",
          )
          .get(subject);
        if (row === null) return "unknown-subject";
        const accountId = Row.parse(row).id;
        const owner = this.#accounts.ownerOf(identity);
        if (owner === accountId) return "already-linked";
        if (owner !== null) return "other-account";
        const held = this.#accounts.identities(accountId);
        if (held.some(({ kind }) => kind === "forum"))
          return "other-forum-user";
        const keep = this.#provenBy(subject, accountId, now);
        if (keep === null) return "not-proven";
        const { changes } = this.#db.run(
          "INSERT OR IGNORE INTO login_nonces (nonce, expires_at) VALUES (?, ?)",
          [`forum-link:${nonce}`, expiresAt],
        );
        if (changes === 0) return "used";
        this.#accounts.attach(accountId, identity, now);
        this.#sessions.endAll(accountId, "linked", keep);
        // Only tidies up: the ID changes before the account could be linked again.
        this.#permits.delete(subject);
        return "linked";
      })
      .immediate();
  }
}
