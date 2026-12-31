import type { Database } from "bun:sqlite";
import { z } from "zod";
import { LOGIN_TTL_SECONDS, sessionHash, sessionToken } from "./auth.ts";
import { Identity, type IdentityKind, type Proof } from "./identity.ts";

export type Session = {
  accountId: string;
  /** The identity that started it. */
  source: Identity;
  startedAt: number;
  expiresAt: number;
};

/** The session that replaces the caller's. Its token must become the cookie. */
export type FreshSession = { token: string; expiresAt: number };

/** What changed on the account when a session ended early. */
const EndReason = z.enum(["linked", "unlinked", "merged"]);
export type EndReason = z.infer<typeof EndReason>;

const SessionRow = z.object({
  accountId: z.uuid(),
  kind: z.string(),
  subject: z.string(),
  startedAt: z.int(),
  expiresAt: z.int(),
});

/** Sessions and the proofs that start them. Callers own the transaction. */
export class Sessions {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  live(token: string | undefined, now: number): Session | null {
    if (token === undefined || !/^[\w-]{43}$/u.test(token)) return null;
    const row = this.#db
      .query(
        `SELECT account_id AS accountId, source_kind AS kind, source_subject AS subject,
           started_at AS startedAt, expires_at AS expiresAt
         FROM account_sessions WHERE token_hash = ? AND expires_at > ?`,
      )
      .get(sessionHash(token), now);
    if (row === null) return null;
    const { kind, subject, ...session } = SessionRow.parse(row);
    return { ...session, source: Identity.parse({ kind, subject }) };
  }

  start(token: string, session: Session): void {
    this.#db.run(
      `INSERT INTO account_sessions
         (token_hash, account_id, source_kind, source_subject, started_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        sessionHash(token),
        session.accountId,
        session.source.kind,
        session.source.subject,
        session.startedAt,
        session.expiresAt,
      ],
    );
  }

  /**
   * Ends every session on the account and starts one in place of `session`. It
   * keeps the same end time, so linking cannot stretch a short forum session.
   */
  replaceAll(session: Session, reason: EndReason): FreshSession {
    this.endAll(session.accountId, reason);
    const token = sessionToken();
    this.start(token, session);
    return { token, expiresAt: session.expiresAt };
  }

  end(token: string): void {
    this.#db.run("DELETE FROM account_sessions WHERE token_hash = ?", [
      sessionHash(token),
    ]);
  }

  endAll(accountId: string, reason: EndReason): void {
    this.#db.run(
      `INSERT OR REPLACE INTO ended_sessions (token_hash, reason, expires_at)
       SELECT token_hash, ?, expires_at FROM account_sessions WHERE account_id = ?`,
      [reason, accountId],
    );
    this.#db.run("DELETE FROM account_sessions WHERE account_id = ?", [
      accountId,
    ]);
  }

  /** Ends every session that began with this kind, and returns how many. */
  endKind(kind: IdentityKind): number {
    return this.#db.run("DELETE FROM account_sessions WHERE source_kind = ?", [
      kind,
    ]).changes;
  }

  /** Ends the sessions of an identity that is about to be unlinked. */
  endUnlinked(identity: Identity): void {
    this.#db.run(
      `INSERT OR REPLACE INTO ended_sessions (token_hash, reason, expires_at)
       SELECT token_hash, 'unlinked', expires_at FROM account_sessions
       WHERE source_kind = ? AND source_subject = ?`,
      [identity.kind, identity.subject],
    );
    this.endFrom(identity);
  }

  /** Why a session was ended early, for whoever still holds its token. */
  endReason(token: string | undefined, now: number): EndReason | null {
    if (token === undefined) return null;
    const row = this.#db
      .query(
        "SELECT reason FROM ended_sessions WHERE token_hash = ? AND expires_at > ?",
      )
      .get(sessionHash(token), now);
    return row === null
      ? null
      : z.object({ reason: EndReason }).parse(row).reason;
  }

  /** Ends every session an identity started, and returns how many. */
  endFrom({ kind, subject }: Identity): number {
    return this.#db.run(
      "DELETE FROM account_sessions WHERE source_kind = ? AND source_subject = ?",
      [kind, subject],
    ).changes;
  }

  /**
   * Refuses an identity's proofs issued up to `issuedThrough`, which is on the
   * issuer's clock. A cutoff never moves back.
   */
  cutOff({ kind, subject }: Identity, issuedThrough: number): void {
    this.#db.run(
      `INSERT INTO identity_cutoffs (kind, subject, issued_through) VALUES (?, ?, ?)
       ON CONFLICT (kind, subject) DO UPDATE
       SET issued_through = max(issued_through, excluded.issued_through)`,
      [kind, subject, issuedThrough],
    );
  }

  /**
   * Whether a proof is current, unused, and not cut off. Its lifetime is read
   * against this server's `now`. The cutoff compares only issuer times.
   */
  acceptsProof(proof: Proof, now: number): boolean {
    const { kind, subject } = proof.identity;
    return (
      proof.issuedAt <= now &&
      proof.expiresAt > now &&
      // Cutoffs are kept only this long.
      proof.expiresAt - proof.issuedAt <= LOGIN_TTL_SECONDS &&
      this.#db
        .query("SELECT 1 FROM login_nonces WHERE nonce = ?")
        .get(proof.nonce) === null &&
      this.#db
        .query(
          "SELECT 1 FROM identity_cutoffs WHERE kind = ? AND subject = ? AND issued_through >= ?",
        )
        .get(kind, subject, proof.issuedAt) === null
    );
  }

  /** Uses up an accepted proof. Throws, undoing the transaction, if it is used. */
  spend(proof: Proof): void {
    this.#db.run("INSERT INTO login_nonces (nonce, expires_at) VALUES (?, ?)", [
      proof.nonce,
      proof.expiresAt,
    ]);
  }
}
