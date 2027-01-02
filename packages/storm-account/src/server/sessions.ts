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

/** Which of an identity's sessions and proofs end when its issuer says so. */
export type Ending = {
  /** On the issuer's clock. Proofs issued up to then are refused. */
  issuedThrough: number;
  /** Every session from such a proof began before this. */
  startedBefore: number;
  /** Whether it also refuses proofs for taking the identity off its account. */
  endsRemovals: boolean;
};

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

  /** Ends the account's sessions, or all but the one with the token to keep. */
  endAll(accountId: string, reason: EndReason, keep?: string): void {
    const kept = keep === undefined ? null : sessionHash(keep);
    this.#db.run(
      `INSERT OR REPLACE INTO ended_sessions (token_hash, reason, expires_at)
       SELECT token_hash, ?, expires_at FROM account_sessions
       WHERE account_id = ? AND token_hash IS NOT ?`,
      [reason, accountId, kept],
    );
    this.#db.run(
      "DELETE FROM account_sessions WHERE account_id = ? AND token_hash IS NOT ?",
      [accountId, kept],
    );
  }

  /** Gives a session a new token, so that a copy of the old one is worth nothing. */
  rotate(token: string, session: Session): FreshSession {
    this.end(token);
    const fresh = sessionToken();
    this.start(fresh, session);
    return { token: fresh, expiresAt: session.expiresAt };
  }

  /**
   * Signs out every browser on the account, or all but those that began with
   * the kind to keep. None of them is told why.
   */
  endAccount(accountId: string, keep: IdentityKind | null): void {
    this.#db.run(
      "DELETE FROM account_sessions WHERE account_id = ? AND source_kind IS NOT ?",
      [accountId, keep],
    );
  }

  /** Ends every session that began with this kind, and returns how many. */
  endKind(kind: IdentityKind): number {
    return this.#db.run("DELETE FROM account_sessions WHERE source_kind = ?", [
      kind,
    ]).changes;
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

  /** Ends an identity's older sessions and proofs, and returns how many sessions. */
  endOlder(
    identity: Identity,
    { issuedThrough, startedBefore, endsRemovals }: Ending,
  ): number {
    if (endsRemovals) this.cutOffWithRemovals(identity, issuedThrough);
    else this.cutOff(identity, issuedThrough);
    return this.endFrom(identity, startedBefore);
  }

  /**
   * Ends every session an identity started, or only those from before a time,
   * and returns how many.
   */
  endFrom({ kind, subject }: Identity, startedBefore?: number): number {
    return this.#db.run(
      `DELETE FROM account_sessions
       WHERE source_kind = ? AND source_subject = ? AND started_at < ?`,
      [kind, subject, startedBefore ?? Number.MAX_SAFE_INTEGER],
    ).changes;
  }

  /**
   * Refuses an identity's proofs issued up to `issuedThrough`, which is on the
   * issuer's clock. A cutoff never moves back.
   */
  cutOff({ kind, subject }: Identity, issuedThrough: number): void {
    this.#cutOff(kind, subject, issuedThrough);
  }

  /**
   * As `cutOff`, and also refuses proofs for taking the identity off its account.
   * For what the issuer itself asks for, such as after a ban, and for after the
   * identity left its account.
   */
  cutOffWithRemovals(identity: Identity, issuedThrough: number): void {
    this.cutOff(identity, issuedThrough);
    this.#cutOff(`${identity.kind}:removal`, identity.subject, issuedThrough);
  }

  /**
   * Whether a proof may take its own identity off the account. Cutoffs that
   * someone on the account caused do not count. Otherwise a stranger there
   * could keep the identity's owner from getting it out.
   */
  acceptsRemoval(proof: Proof, now: number): boolean {
    const { kind, subject } = proof.identity;
    return (
      this.#isFresh(proof, now) &&
      !this.#isCutOff(`${kind}:removal`, subject, proof.issuedAt)
    );
  }

  /**
   * Refuses sign-ins with an identity begun up to now. Its proofs still count
   * for changes under way, which stay with whoever began them.
   */
  cutOffSignIns({ kind, subject }: Identity, now: number): void {
    this.#cutOff(`${kind}:sign-in`, subject, now);
  }

  /** Whether a proof may start a session. */
  acceptsSignIn(proof: Proof, now: number): boolean {
    const { kind, subject } = proof.identity;
    return (
      this.acceptsProof(proof, now) &&
      !this.#isCutOff(`${kind}:sign-in`, subject, proof.issuedAt)
    );
  }

  #cutOff(scope: string, subject: string, issuedThrough: number): void {
    this.#db.run(
      `INSERT INTO identity_cutoffs (kind, subject, issued_through) VALUES (?, ?, ?)
       ON CONFLICT (kind, subject) DO UPDATE
       SET issued_through = max(issued_through, excluded.issued_through)`,
      [scope, subject, issuedThrough],
    );
  }

  #isCutOff(scope: string, subject: string, issuedAt: number): boolean {
    return (
      this.#db
        .query(
          "SELECT 1 FROM identity_cutoffs WHERE kind = ? AND subject = ? AND issued_through >= ?",
        )
        .get(scope, subject, issuedAt) !== null
    );
  }

  /**
   * Whether a proof is current, unused, and not cut off. Its lifetime is read
   * against this server's `now`. The cutoff compares only issuer times.
   */
  acceptsProof(proof: Proof, now: number): boolean {
    const { kind, subject } = proof.identity;
    return (
      this.#isFresh(proof, now) &&
      !this.#isCutOff(kind, subject, proof.issuedAt)
    );
  }

  #isFresh(proof: Proof, now: number): boolean {
    return (
      proof.issuedAt <= now &&
      proof.expiresAt > now &&
      // Cutoffs are kept only this long.
      proof.expiresAt - proof.issuedAt <= LOGIN_TTL_SECONDS &&
      this.#db
        .query("SELECT 1 FROM login_nonces WHERE nonce = ?")
        .get(proof.nonce) === null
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
