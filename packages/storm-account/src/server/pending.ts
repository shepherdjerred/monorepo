import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Method } from "./account-results.ts";
import type { Accounts } from "./accounts.ts";
import { LOGIN_TTL_SECONDS, sessionHash, sessionToken } from "./auth.ts";
import { Proof, type Identity, type IdentityKind } from "./identity.ts";
import { prune } from "./retention.ts";
import type { FreshSession, Session, Sessions } from "./sessions.ts";

/** What a browser holds: its session, and the secret of the change it began. */
export type Holder = {
  session: string | undefined;
  change: string | undefined;
};

export type Outcome =
  | "link"
  | "merge"
  | "unlink"
  /** Both accounts hold one of the same kind. */
  | "kind-conflict";

export type PendingView = {
  action: "link" | "unlink";
  kind: IdentityKind;
  expiresAt: number;
  /** What must still be proven: a method already here, or the new one. */
  needs: ("own" | "added")[];
  /** What confirming would do. Null until everything is proven. */
  preview: {
    /** Names exactly what is shown. Confirming anything else is refused. */
    id: string;
    outcome: Outcome;
    yours: Method[];
    theirs: Method[];
    conflicts: IdentityKind[];
  } | null;
};

export type StartResult =
  | { status: "started"; change: string }
  | { status: "signed-out" | "kind-taken" | "not-linked" | "last-sign-in" };

export type AttachResult =
  | "attached"
  /** No change is waiting in this browser. */
  | "nothing-pending"
  | "proof-refused"
  /** It is neither this account's nor what the change adds. */
  | "wrong-identity"
  /** A forum user, whose account has a stronger method to prove instead. */
  | "forum-not-enough"
  /** The change already has a proof of someone else. It must start again. */
  | "different-identity";

export type ConfirmResult =
  | { status: "linked" | "merged"; session: FreshSession }
  /** `session` is null if this browser signed in with what was removed. */
  | { status: "unlinked"; session: FreshSession | null }
  /** What was shown is no longer what would happen. Nothing changed. */
  | { status: "changed" }
  | { status: "nothing-pending" | "last-sign-in" };

const StoredProof = z
  .string()
  .transform((text) => Proof.parse(JSON.parse(text)))
  .nullable();
const ChangeRow = z.object({
  action: z.enum(["link", "unlink"]),
  kind: z.enum(["minecraft", "discord", "forum"]),
  own: StoredProof,
  added: StoredProof,
  expiresAt: z.int(),
});
type ChangeRow = z.infer<typeof ChangeRow>;

/**
 * Changes to an account's sign-in methods that still need proofs or a
 * confirmation.
 *
 * A change belongs to one session and one browser. The browser holds a second
 * secret, so someone with a stolen session cannot add a proof to a change its
 * owner began. Each method is one write transaction.
 */
export class PendingChanges {
  readonly #db: Database;
  readonly #sessions: Sessions;
  readonly #accounts: Accounts;

  constructor(db: Database, sessions: Sessions, accounts: Accounts) {
    this.#db = db;
    this.#sessions = sessions;
    this.#accounts = accounts;
  }

  /** Begins a change in place of any other on this session. */
  start(
    token: string | undefined,
    { action, kind }: { action: "link" | "unlink"; kind: IdentityKind },
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): StartResult {
    return this.#write(now, (): StartResult => {
      const session = this.#sessions.live(token, now);
      if (token === undefined || session === null)
        return { status: "signed-out" };
      const held = this.#accounts.identities(session.accountId);
      const holds = held.some((entry) => entry.kind === kind);
      if (action === "link" && holds) return { status: "kind-taken" };
      if (action === "unlink") {
        if (!holds) return { status: "not-linked" };
        if (
          !held.some(
            (entry) => entry.kind !== kind && signInKinds.has(entry.kind),
          )
        )
          return { status: "last-sign-in" };
      }
      const change = sessionToken();
      this.#db.run(
        `INSERT OR REPLACE INTO connection_changes
           (session_hash, browser_hash, action, kind, started_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          sessionHash(token),
          sessionHash(change),
          action,
          kind,
          now,
          now + LOGIN_TTL_SECONDS,
        ],
      );
      return { status: "started", change };
    });
  }

  /** Whether this browser holds a change that is still open. */
  open(holder: Holder, now: number): boolean {
    return this.#find(holder, now) !== null;
  }

  /**
   * Adds a proof to this browser's change. It is not used up until the change
   * is confirmed. A later proof takes its place only if it is of the same
   * identity, so a page elsewhere cannot swap in another person.
   */
  attach(holder: Holder, proof: Proof, now: number): AttachResult {
    return this.#write(now, (): AttachResult => {
      const found = this.#find(holder, now);
      if (found === null) return "nothing-pending";
      if (!this.#sessions.acceptsProof(proof, now)) return "proof-refused";
      const { change, session } = found;
      const owner = this.#accounts.ownerOf(proof.identity);
      const slot =
        owner === session.accountId
          ? "own_proof"
          : change.action === "link" && proof.identity.kind === change.kind
            ? "added_proof"
            : null;
      if (slot === null) return "wrong-identity";
      const removing = change.action === "unlink" ? change.kind : null;
      if (!this.#accounts.isEnough(proof.identity, owner, removing))
        return "forum-not-enough";
      const { own, added } = this.#counting(change, session, now);
      const held = slot === "own_proof" ? own : added;
      if (held !== null && !isSame(held.identity, proof.identity))
        return "different-identity";
      this.#db.run(
        `UPDATE connection_changes SET ${slot} = ? WHERE session_hash = ?`,
        [JSON.stringify(proof), found.sessionHash],
      );
      return "attached";
    });
  }

  /**
   * Whether this browser began connecting a forum user and proved that the
   * account is theirs, so that only the forum's half is missing.
   */
  readyForForum(
    holder: Holder,
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ) {
    const found = this.#find(holder, now);
    if (found?.change.action !== "link" || found.change.kind !== "forum")
      return null;
    const { own } = this.#counting(found.change, found.session, now);
    return own === null || !signInKinds.has(own.identity.kind)
      ? null
      : { own, session: found.session };
  }

  /**
   * Uses that proof up and closes the change. The forum itself then says which
   * forum user it is. Returns null if there is no such proof.
   *
   * The session gets a new token, which only this browser learns. A stolen copy
   * of the old one could otherwise use what the link adds.
   */
  takeForForum(
    holder: Holder,
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): FreshSession | null {
    return this.#write(now, () => {
      const ready = this.readyForForum(holder, signInKinds, now);
      if (ready === null || holder.session === undefined) return null;
      this.#sessions.spend(ready.own);
      // The foreign key deletes the change too.
      return this.#sessions.rotate(holder.session, ready.session);
    });
  }

  /** Whether this browser's open change proves the account's own Discord user. */
  provesOwnDiscord(holder: Holder, now: number): boolean {
    const own = this.#find(holder, now)?.change.own ?? null;
    return this.#usable(own, now)?.identity.kind === "discord";
  }

  view(holder: Holder, now: number): PendingView | null {
    return this.#db.transaction(() => {
      const found = this.#find(holder, now);
      return found === null
        ? null
        : this.#view(found.change, found.session, now);
    })();
  }

  /**
   * Does what the preview named by `previewId` showed, and nothing else. The
   * account is read again here, so a change made meanwhile is refused.
   */
  confirm(
    holder: Holder,
    previewId: string,
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): ConfirmResult {
    return this.#write(now, (): ConfirmResult => {
      const found = this.#find(holder, now);
      if (found === null) return { status: "nothing-pending" };
      const { change, session, token } = found;
      const { preview } = this.#view(change, session, now);
      const { own, added } = change;
      if (own === null || preview?.id !== previewId)
        return { status: "changed" };
      // A method may have been switched off since it was proven.
      for (const proof of [own, added])
        if (proof !== null && !signInKinds.has(proof.identity.kind))
          return { status: "changed" };

      const result = this.#act(
        preview.outcome,
        { token, own, added, kind: change.kind },
        signInKinds,
        now,
      );
      if (result.status === "last-sign-in" || result.status === "changed")
        return result;
      this.#accounts.rememberUsername(own);
      if (added !== null) this.#accounts.rememberUsername(added);
      this.#db.run("DELETE FROM connection_changes WHERE session_hash = ?", [
        found.sessionHash,
      ]);
      return result;
    });
  }

  cancel(holder: Holder, now: number): void {
    this.#write(now, () => {
      const found = this.#find(holder, now);
      if (found === null) return;
      this.#db.run("DELETE FROM connection_changes WHERE session_hash = ?", [
        found.sessionHash,
      ]);
    });
  }

  #act(
    outcome: Outcome,
    {
      token,
      own,
      added,
      kind,
    }: { token: string; own: Proof; added: Proof | null; kind: IdentityKind },
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): ConfirmResult {
    if (outcome === "unlink") {
      const result = this.#accounts.unlink(
        token,
        own,
        { kind, signInKinds },
        now,
      );
      return result.status === "unlinked" || result.status === "last-sign-in"
        ? result
        : { status: "changed" };
    }
    if (added === null) return { status: "changed" };
    if (outcome === "link") {
      const result = this.#accounts.link(token, { own, added }, now);
      return result.status === "linked" ? result : { status: "changed" };
    }
    if (outcome === "merge") {
      const result = this.#accounts.merge(token, { own, other: added }, now);
      return result.status === "merged" ? result : { status: "changed" };
    }
    // A conflict was shown, and there is nothing to confirm about it.
    return { status: "changed" };
  }

  #view(change: ChangeRow, session: Session, now: number): PendingView {
    const { action, kind, expiresAt } = change;
    const { own, added } = this.#counting(change, session, now);
    const needs: PendingView["needs"] = [];
    if (own === null) needs.push("own");
    if (action === "link" && added === null) needs.push("added");
    const base = { action, kind, expiresAt, needs };
    if (own === null || (action === "link" && added === null))
      return { ...base, preview: null };

    const yours = this.#accounts.identities(session.accountId);
    const owner =
      added === null ? null : this.#accounts.ownerOf(added.identity);
    const theirs =
      owner === null
        ? added === null
          ? []
          : [added.identity]
        : this.#accounts.identities(owner);
    const conflicts =
      action === "link"
        ? theirs
            .map((entry) => entry.kind)
            .filter((entry) => yours.some((held) => held.kind === entry))
        : [];
    const outcome = this.#outcome(action, owner, conflicts);
    // The rest is by kind only. A shared link proves the player, and must not
    // show whoever holds it which Discord user is beside them.
    const name = (entry: Identity): Method => {
      const proof = [own, added].find(
        (candidate) => candidate !== null && isSame(candidate.identity, entry),
      );
      return {
        kind: entry.kind,
        name:
          proof == null
            ? null
            : (proof.username ?? this.#accounts.describe(entry).name),
        ...(proof != null && entry.kind === "forum"
          ? { userNumber: entry.subject }
          : {}),
      };
    };
    return {
      ...base,
      preview: {
        id: createHash("sha256")
          .update(
            JSON.stringify([outcome, own.nonce, added?.nonce, yours, theirs]),
          )
          .digest("base64url"),
        outcome,
        yours: yours.map((entry) => name(entry)),
        theirs: theirs.map((entry) => name(entry)),
        conflicts,
      },
    };
  }

  #outcome(
    action: "link" | "unlink",
    owner: string | null,
    conflicts: IdentityKind[],
  ): Outcome {
    if (action === "unlink") return "unlink";
    if (conflicts.length > 0) return "kind-conflict";
    return owner === null ? "link" : "merge";
  }

  /** The change's proofs that still show what they were given for. */
  #counting(change: ChangeRow, { accountId }: Session, now: number) {
    const removing = change.action === "unlink" ? change.kind : null;
    const own = this.#usable(change.own, now);
    const added = this.#usable(change.added, now);
    return {
      // It may have been unlinked from another device since it was proven.
      own:
        own !== null &&
        this.#accounts.ownerOf(own.identity) === accountId &&
        this.#accounts.isEnough(own.identity, accountId, removing)
          ? own
          : null,
      // Its account may have gained a stronger method since.
      added:
        added !== null &&
        this.#accounts.isEnough(
          added.identity,
          this.#accounts.ownerOf(added.identity),
          removing,
        )
          ? added
          : null,
    };
  }

  #usable(proof: Proof | null, now: number): Proof | null {
    return proof !== null && this.#sessions.acceptsProof(proof, now)
      ? proof
      : null;
  }

  #find(holder: Holder, now: number) {
    const { session: token, change: secret } = holder;
    if (token === undefined || secret === undefined) return null;
    const session = this.#sessions.live(token, now);
    if (session === null) return null;
    const hash = sessionHash(token);
    const row = this.#db
      .query(
        `SELECT action, kind, own_proof AS own, added_proof AS added, expires_at AS expiresAt
         FROM connection_changes
         WHERE session_hash = ? AND browser_hash = ? AND expires_at > ?`,
      )
      .get(hash, sessionHash(secret), now);
    return row === null
      ? null
      : { change: ChangeRow.parse(row), session, sessionHash: hash, token };
  }

  #write<Result>(now: number, act: () => Result): Result {
    return this.#db
      .transaction(() => {
        prune(this.#db, now);
        return act();
      })
      .immediate();
  }
}

function isSame(left: Identity, right: Identity): boolean {
  return left.kind === right.kind && left.subject === right.subject;
}
