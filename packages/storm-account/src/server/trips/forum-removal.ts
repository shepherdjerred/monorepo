import type { Database } from "bun:sqlite";
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Accounts } from "#account/server/accounts.ts";
import { readSigned, setPrivate } from "#account/server/auth.ts";
import { Proof, type IdentityKind } from "#account/server/identity.ts";
import { prune } from "#account/server/retention.ts";
import type { Sessions } from "#account/server/sessions.ts";

export const REMOVAL_COOKIE = "__Host-storm-forum-removal";

export type RemovalView = {
  /** Names exactly what is shown. Confirming anything else is refused. */
  id: string;
  username: string;
  /** The forum's public number for them. Anyone can copy a name, not this. */
  userNumber: string;
  expiresAt: number;
  outcome:
    | "remove"
    | "not-connected"
    /** Removing it would leave an account that nobody can open. */
    | "only-sign-in";
};
export type RemovalResult = "removed" | "changed" | "nothing-pending";

/**
 * Takes a forum user off its account with nothing but a new proof of that user.
 *
 * It needs no session, and the proof waits in a signed cookie, not in the
 * database. So nobody else on the account can interrupt it, by signing out every
 * browser or by changing the account. Someone may have added their own Discord
 * user with a stolen forum login, and the forum user's owner must get out.
 *
 * It ends only sessions that began with the forum, and never says what else is
 * on the account. The key is random for each process, so a restart means
 * starting again.
 */
export class ForumRemoval {
  readonly #key = randomBytes(32);
  readonly #db: Database;
  readonly #sessions: Sessions;
  readonly #accounts: Accounts;

  constructor(db: Database, sessions: Sessions, accounts: Accounts) {
    this.#db = db;
    this.#sessions = sessions;
    this.#accounts = accounts;
  }

  /** Keeps the proof in this browser until its owner confirms. */
  offer(headers: Headers, proof: Proof, now: number): void {
    const payload = Buffer.from(JSON.stringify(proof)).toString("base64url");
    const signature = createHmac("sha256", this.#key)
      .update(payload)
      .digest("base64url");
    setPrivate(
      headers,
      REMOVAL_COOKIE,
      `${payload}.${signature}`,
      proof.expiresAt - now,
    );
  }

  /** What confirming would do. Null if nothing waits in this browser. */
  view(
    cookie: string | undefined,
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): RemovalView | null {
    const proof = this.#read(cookie, now);
    if (proof === null) return null;
    const { username = "", expiresAt } = proof;
    const owner = this.#accounts.ownerOf(proof.identity);
    return {
      id: idOf(proof),
      username,
      userNumber: proof.identity.subject,
      expiresAt,
      outcome:
        owner === null
          ? "not-connected"
          : this.#accounts
                .identities(owner)
                .some(({ kind }) => kind !== "forum" && signInKinds.has(kind))
            ? "remove"
            : "only-sign-in",
    };
  }

  confirm(
    cookie: string | undefined,
    id: string,
    signInKinds: ReadonlySet<IdentityKind>,
    now: number,
  ): RemovalResult {
    return this.#db
      .transaction((): RemovalResult => {
        prune(this.#db, now);
        const proof = this.#read(cookie, now);
        if (proof === null) return "nothing-pending";
        const { identity } = proof;
        const owner = this.#accounts.ownerOf(identity);
        const view = this.view(cookie, signInKinds, now);
        if (owner === null || view?.id !== id || view.outcome !== "remove")
          return "changed";
        this.#sessions.spend(proof);
        this.#accounts.detach(owner, identity, now);
        return "removed";
      })
      .immediate();
  }

  #read(cookie: string | undefined, now: number): Proof | null {
    const proof = readSigned(Proof, cookie, this.#key);
    return proof !== null && this.#sessions.acceptsRemoval(proof, now)
      ? proof
      : null;
  }
}

function idOf({ nonce }: Proof): string {
  return createHash("sha256").update(nonce).digest("base64url");
}
