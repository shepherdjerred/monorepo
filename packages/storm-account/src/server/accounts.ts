import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Identity, type IdentityKind, type Proof } from "./identity.ts";
import { IdentityEvents } from "./identity-events.ts";
import { prune } from "./retention.ts";
import type { EndReason, FreshSession, Session, Sessions } from "./sessions.ts";

const Name = z.object({ name: z.string().nullable() });

/** A sign-in method as its owner sees it. A Discord ID is never included. */
export type Method = { kind: IdentityKind; name: string | null };

export type AccountOverview = {
  methods: (Method & { canUnlink: boolean })[];
  /**
   * This very sign-in created the account, from Discord. Someone who expected
   * their old account may be signed in to a different Discord.
   */
  startedWithDiscord: boolean;
  /** What this session signed in with. Removing it ends this session too. */
  signedInWith: IdentityKind;
};

const Owner = z.object({ account_id: z.uuid() });

/** The results that changed something, and so use up the caller's own proof. */
const CHANGED: ReadonlySet<string> = new Set(["linked", "unlinked", "merged"]);

function parsed(proof: Proof): Proof {
  return { ...proof, identity: Identity.parse(proof.identity) };
}

/** Nothing changed, because the caller did not show it may act. */
type Unconfirmed = {
  status:
    | "signed-out"
    /** The proof of the caller's own account was refused. */
    | "confirmation-refused";
};

export type LinkResult =
  | { status: "linked"; session: FreshSession }
  | Unconfirmed
  | {
      status:
        | "proof-refused"
        | "already-linked"
        /** Another account holds this identity. The same proofs can merge them. */
        | "identity-taken"
        /** This account already holds a different identity of this kind. */
        | "kind-taken";
    };

export type UnlinkResult =
  | Unconfirmed
  /** `session` is null if the caller signed in with what was removed. */
  | { status: "unlinked"; session: FreshSession | null }
  | { status: "not-linked" }
  | { status: "last-sign-in" };

export type MergeResult =
  | { status: "merged"; session: FreshSession }
  | { status: "kind-conflict"; kinds: IdentityKind[] }
  | Unconfirmed
  | { status: "proof-refused" | "same-account" | "unknown-identity" };

/** Which browsers were signed out. */
export type SignOutResult =
  | "everywhere"
  | "all-but-minecraft"
  | "not-signed-in";

/**
 * Accounts and the identities linked to them.
 *
 * Each method is one write transaction. `link`, `unlink` and `merge` take the
 * session token and `own`, a proof of an identity already on that session's
 * account. A stolen session is then not enough to change who the account
 * belongs to. A refusal changes nothing and leaves every proof unused, so the
 * next step can use them. See `Proof` for what the caller must check.
 *
 * `now` is always this server's clock.
 */
export class Accounts {
  readonly #db: Database;

  readonly #sessions: Sessions;

  readonly events: IdentityEvents;

  constructor(db: Database, sessions: Sessions) {
    this.#db = db;
    this.events = new IdentityEvents(db);
    this.#sessions = sessions;
  }

  /** Lists an account's identities. Discord IDs are private. */
  identities(accountId: string): Identity[] {
    return z
      .array(Identity)
      .parse(
        this.#db
          .query(
            "SELECT kind, subject FROM identities WHERE account_id = ? ORDER BY kind",
          )
          .all(accountId),
      );
  }

  /**
   * What an identity's owner may call it: the player's name, or the Discord
   * username. A player who never synced has only their public ID.
   */
  describe({ kind, subject }: Identity): Method {
    switch (kind) {
      case "minecraft": {
        const row = this.#db
          .query(
            "SELECT data ->> 'playerName' AS name FROM snapshots WHERE player_id = ?",
          )
          .get(subject);
        return { kind, name: row === null ? subject : Name.parse(row).name };
      }
      case "discord": {
        const row = this.#db
          .query(
            "SELECT username AS name FROM identities WHERE kind = ? AND subject = ?",
          )
          .get(kind, subject);
        return { kind, name: row === null ? null : Name.parse(row).name };
      }
      case "forum":
        return { kind, name: null };
    }
  }

  /**
   * The account's methods. `provedDiscord` says that this browser just proved
   * the linked Discord user. Without that, only a session that began with
   * Discord sees the username, because a sign-in link can be shared.
   */
  overview(
    { accountId, source, startedAt }: Session,
    {
      signInKinds,
      provedDiscord,
    }: { signInKinds: ReadonlySet<IdentityKind>; provedDiscord: boolean },
  ): AccountOverview {
    const linked = this.identities(accountId);
    const showDiscord = provedDiscord || source.kind === "discord";
    const { created_at: createdAt } = z
      .object({ created_at: z.int() })
      .parse(
        this.#db
          .query("SELECT created_at FROM accounts WHERE id = ?")
          .get(accountId),
      );
    return {
      methods: linked.map((identity) => ({
        ...(showDiscord || identity.kind !== "discord"
          ? this.describe(identity)
          : { kind: identity.kind, name: null }),
        canUnlink: linked.some(
          (other) =>
            other.kind !== identity.kind && signInKinds.has(other.kind),
        ),
      })),
      startedWithDiscord:
        source.kind === "discord" &&
        linked.length === 1 &&
        createdAt === startedAt,
      signedInWith: source.kind,
    };
  }

  /**
   * Ends the account's sessions, this one too, and refuses links and sign-ins
   * begun before now. It needs no new proof, because the owner can always sign
   * in again and it takes nothing away from the account.
   *
   * Minecraft is how a player gets an account back. So a session that began
   * another way leaves Minecraft's sessions, links and changes under way alone.
   * Otherwise someone whose Discord a player was tricked into connecting could
   * keep signing the player out before they finish removing it.
   */
  signOutEverywhere(token: string | undefined, now: number): SignOutResult {
    return this.#db
      .transaction((): SignOutResult => {
        prune(this.#db, now);
        const session = this.#sessions.live(token, now);
        if (session === null) return "not-signed-in";
        const { accountId, source } = session;
        const held = this.identities(accountId);
        if (
          source.kind === "minecraft" ||
          held.every(({ kind }) => kind !== "minecraft")
        ) {
          this.#cutOffAll(accountId, now);
          this.#sessions.endAccount(accountId, null);
          return "everywhere";
        }
        for (const identity of held)
          if (identity.kind !== "minecraft")
            this.#sessions.cutOffSignIns(identity, now);
        this.#sessions.endAccount(accountId, "minecraft");
        return "all-but-minecraft";
      })
      .immediate();
  }

  findOrCreate(input: Identity, now: number): string {
    const identity = Identity.parse(input);
    return this.#db
      .transaction(() => {
        const existing = this.#owner(identity);
        if (existing !== null) return existing;
        const id = crypto.randomUUID();
        this.#db.run("INSERT INTO accounts (id, created_at) VALUES (?, ?)", [
          id,
          now,
        ]);
        this.#insert(id, identity, now);
        return id;
      })
      .immediate();
  }

  /** Which account an identity belongs to. */
  ownerOf(input: Identity): string | null {
    return this.#owner(Identity.parse(input));
  }

  /** Keeps the username a proof names. It can change between sign-ins. */
  rememberUsername({ identity, username }: Proof): void {
    if (username === undefined) return;
    this.#db.run(
      "UPDATE identities SET username = ? WHERE kind = ? AND subject = ?",
      [username, identity.kind, identity.subject],
    );
  }

  /**
   * Links the identity `added` proves to the session's account. Every session
   * on the account ends, because each would otherwise gain what it adds.
   */
  link(
    token: string,
    { own, added }: { own: Proof; added: Proof },
    now: number,
  ): LinkResult {
    const proof = parsed(added);
    const { identity } = proof;
    return this.#confirmed(token, own, now, (session): LinkResult => {
      const { accountId } = session;
      if (!this.#sessions.acceptsProof(proof, now))
        return { status: "proof-refused" };
      const owner = this.#owner(identity);
      if (owner === accountId) return { status: "already-linked" };
      if (owner !== null) return { status: "identity-taken" };
      if (this.identities(accountId).some(({ kind }) => kind === identity.kind))
        return { status: "kind-taken" };
      this.#sessions.spend(proof);
      this.#insert(accountId, identity, now);
      this.#notifyAdded(accountId, [identity], now);
      return { status: "linked", session: this.#renew(session, "linked", now) };
    });
  }

  /**
   * Removes an identity from the session's account and ends every session on
   * it. Whoever added that identity may be signed in another way, and may hold
   * links from before. The caller gets a new session, unless it signed in with
   * what is removed.
   *
   * `signInKinds` names the kinds people can sign in with right now. A linked
   * identity whose sign-in is switched off would not let its owner back in, so
   * it does not count as another way to sign in.
   */
  unlink(
    token: string,
    own: Proof,
    {
      kind,
      signInKinds,
    }: { kind: IdentityKind; signInKinds: ReadonlySet<IdentityKind> },
    now: number,
  ): UnlinkResult {
    return this.#confirmed(token, own, now, (session): UnlinkResult => {
      const { accountId } = session;
      const linked = this.identities(accountId);
      const identity = linked.find((entry) => entry.kind === kind);
      if (identity === undefined) return { status: "not-linked" };
      if (
        !linked.some(
          (entry) => entry !== identity && signInKinds.has(entry.kind),
        )
      )
        return { status: "last-sign-in" };
      this.#cutOffAll(accountId, now);
      let renewed: FreshSession | null = null;
      if (session.source.kind === kind)
        this.#sessions.endAll(accountId, "unlinked");
      else renewed = this.#sessions.replaceAll(session, "unlinked");
      this.#db.run("DELETE FROM identities WHERE kind = ? AND subject = ?", [
        identity.kind,
        identity.subject,
      ]);
      this.events.record({ action: "unlink", accountId }, identity, now);
      const player = linked.find((entry) => entry.kind === "minecraft");
      if (player !== undefined) this.#notify(player, "removed", kind, now);
      return { status: "unlinked", session: renewed };
    });
  }

  /**
   * Moves every identity from the account `other` proves to the session's
   * account, and deletes the emptied one.
   *
   * - It refuses when both accounts hold the same kind. Choosing one would
   *   silently unlink the other; the owner can unlink one first.
   * - It ends every session on both accounts. They were started to reach less
   *   than the merged account holds.
   */
  merge(
    token: string,
    { own, other }: { own: Proof; other: Proof },
    now: number,
  ): MergeResult {
    const proof = parsed(other);
    return this.#confirmed(token, own, now, (session): MergeResult => {
      const { accountId } = session;
      if (!this.#sessions.acceptsProof(proof, now))
        return { status: "proof-refused" };
      const absorbedId = this.#owner(proof.identity);
      if (absorbedId === null) return { status: "unknown-identity" };
      if (absorbedId === accountId) return { status: "same-account" };
      const held = new Set(this.identities(accountId).map(({ kind }) => kind));
      const moving = this.identities(absorbedId);
      const kinds = moving
        .map(({ kind }) => kind)
        .filter((kind) => held.has(kind));
      if (kinds.length > 0) return { status: "kind-conflict", kinds };

      this.#sessions.spend(proof);
      this.#sessions.endAll(absorbedId, "merged");
      this.#db.run(
        "UPDATE identities SET account_id = ? WHERE account_id = ?",
        [accountId, absorbedId],
      );
      this.#db.run("DELETE FROM accounts WHERE id = ?", [absorbedId]);
      for (const moved of moving)
        this.events.record(
          { action: "merge", accountId, fromAccountId: absorbedId },
          moved,
          now,
        );
      this.#notifyAdded(accountId, moving, now);
      return { status: "merged", session: this.#renew(session, "merged", now) };
    });
  }

  /**
   * Ends every session this identity started, and refuses its proofs issued up
   * to `issuedThrough`, so one handed out before a ban cannot start another.
   * Returns how many sessions ended.
   *
   * `issuedThrough` must come from the clock of whoever issues the proofs, such
   * as the time the forum recorded for the ban. `now` is this server's clock.
   * The two can differ, and using `now` for both would let a proof from a fast
   * issuer through.
   */
  endSessionsFrom(
    input: Identity,
    { issuedThrough, now }: { issuedThrough: number; now: number },
  ): number {
    const identity = Identity.parse(input);
    return this.#db
      .transaction(() => {
        prune(this.#db, now);
        this.#sessions.cutOff(identity, issuedThrough);
        return this.#sessions.endFrom(identity);
      })
      .immediate();
  }

  /**
   * Erases an unlinked identity's ID from the record now, instead of after
   * 90 days. The events stay.
   */
  eraseUnlinked(input: Identity): "erased" | "still-linked" {
    const identity = Identity.parse(input);
    return this.#db
      .transaction(() => {
        if (this.#owner(identity) !== null) return "still-linked";
        this.#db.run(
          "UPDATE identity_events SET subject = NULL WHERE kind = ? AND subject = ?",
          [identity.kind, identity.subject],
        );
        return "erased";
      })
      .immediate();
  }

  /**
   * Runs `act` in one transaction, once the session is live and `own` proves an
   * identity on its account. Uses `own` up only if `act` succeeds.
   */
  #confirmed<Result extends { status: string }>(
    token: string,
    own: Proof,
    now: number,
    act: (session: Session) => Result,
  ): Result | Unconfirmed {
    const proof = parsed(own);
    return this.#db
      .transaction((): Result | Unconfirmed => {
        prune(this.#db, now);
        const session = this.#sessions.live(token, now);
        if (session === null) return { status: "signed-out" };
        if (
          this.#owner(proof.identity) !== session.accountId ||
          !this.#sessions.acceptsProof(proof, now)
        )
          return { status: "confirmation-refused" };
        const result = act(session);
        if (CHANGED.has(result.status)) this.#sessions.spend(proof);
        return result;
      })
      .immediate();
  }

  /**
   * Replaces the account's sessions after it gained an identity, and refuses
   * proofs issued before that. Each would otherwise open the larger account.
   */
  #renew(session: Session, reason: EndReason, now: number): FreshSession {
    this.#cutOffAll(session.accountId, now);
    return this.#sessions.replaceAll(session, reason);
  }

  /**
   * Refuses every proof of this account's identities issued up to now.
   *
   * The cutoff uses this server's clock, because nobody told us the issuer's.
   * A proof from an issuer whose clock is ahead can outlive it by that much.
   */
  #cutOffAll(accountId: string, now: number): void {
    for (const identity of this.identities(accountId))
      this.#sessions.cutOff(identity, now);
  }

  /**
   * Tells the account's player what they now share an account with. `added` is
   * what just arrived. If that is the player, everything else is news to them.
   */
  #notifyAdded(accountId: string, added: Identity[], now: number): void {
    const all = this.identities(accountId);
    const player = all.find(({ kind }) => kind === "minecraft");
    if (player === undefined) return;
    const arrived = added.some(({ kind }) => kind === "minecraft");
    const news = arrived
      ? all.filter(({ kind }) => added.every((entry) => entry.kind !== kind))
      : added;
    for (const { kind } of news) this.#notify(player, "added", kind, now);
  }

  #notify(
    player: Identity,
    action: "added" | "removed",
    kind: IdentityKind,
    now: number,
  ): void {
    this.#db.run(
      "INSERT INTO player_notices (id, player_id, action, kind, at) VALUES (?, ?, ?, ?, ?)",
      [crypto.randomUUID(), player.subject, action, kind, now],
    );
  }

  #owner(identity: Identity): string | null {
    const row = this.#db
      .query("SELECT account_id FROM identities WHERE kind = ? AND subject = ?")
      .get(identity.kind, identity.subject);
    return row === null ? null : Owner.parse(row).account_id;
  }

  #insert(accountId: string, identity: Identity, now: number): void {
    this.#db.run(
      "INSERT INTO identities (kind, subject, account_id, linked_at) VALUES (?, ?, ?, ?)",
      [identity.kind, identity.subject, accountId, now],
    );
    this.events.record({ action: "link", accountId }, identity, now);
  }
}
