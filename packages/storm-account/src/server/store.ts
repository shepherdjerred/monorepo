import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  Acknowledgement,
  Change,
  Notice,
  PlayerId,
  SettingValue,
  Snapshot,
  type NewChange,
} from "#account/contract.ts";
import { Accounts } from "./accounts.ts";
import { SESSION_TTL_SECONDS, nowSeconds } from "./auth.ts";
import { accepts, webSettings } from "./catalog.ts";
import { Identity, type IdentityKind, type Proof } from "./identity.ts";
import { openDatabase } from "./migrations.ts";
import { PendingChanges } from "./pending.ts";
import { prune } from "./retention.ts";
import { Sessions, type EndReason, type Session } from "./sessions.ts";

const ChangeState = z.strictObject({
  id: z.uuid(),
  key: z.string(),
  value: z.string(),
  ack: z.string().nullable(),
});

export class AccountStore {
  readonly #db: Database;
  readonly #sessions: Sessions;
  readonly accounts: Accounts;
  readonly pendingChanges: PendingChanges;

  constructor(path: string, now = nowSeconds()) {
    this.#db = openDatabase(path, now);
    this.#sessions = new Sessions(this.#db);
    this.accounts = new Accounts(this.#db, this.#sessions);
    this.pendingChanges = new PendingChanges(
      this.#db,
      this.#sessions,
      this.accounts,
    );
  }

  close(): void {
    this.#db.close();
  }

  /**
   * Uses up a proof and starts a session, creating an account if needed.
   * Returns false if the proof is used, expired, or refused. `replaces` is the
   * session this browser already had, which ends with the change.
   */
  consume(
    proof: Proof,
    token: string,
    now: number,
    replaces?: string,
  ): boolean {
    const identity = Identity.parse(proof.identity);
    return this.#db
      .transaction(() => {
        prune(this.#db, now);
        const checked = { ...proof, identity };
        if (!this.#sessions.acceptsSignIn(checked, now)) return false;
        this.#sessions.spend(checked);
        const accountId = this.accounts.findOrCreate(identity, now);
        this.accounts.rememberUsername(checked);
        if (replaces !== undefined) this.#sessions.end(replaces);
        this.#sessions.start(token, {
          accountId,
          source: identity,
          startedAt: now,
          expiresAt: now + SESSION_TTL_SECONDS[identity.kind],
        });
        return true;
      })
      .immediate();
  }

  /**
   * The players' names, if a sign-in with `proof` would move this session to
   * another account. Null if it would not, or if the proof would be refused.
   */
  switching(
    proof: Proof,
    token: string | undefined,
    now: number,
  ): { from: string | null; to: string } | null {
    const { identity } = proof;
    const session = this.session(token, now);
    if (session === null || !this.#sessions.acceptsSignIn(proof, now))
      return null;
    const held = this.accounts.identities(session.accountId);
    if (
      held.some(
        ({ kind, subject }) =>
          kind === identity.kind && subject === identity.subject,
      )
    )
      return null;
    const from = held.find(({ kind }) => kind === "minecraft")?.subject;
    return {
      from: from === undefined ? null : this.playerName(from),
      to: this.playerName(identity.subject),
    };
  }

  /** What to call a player, which is the ID of one who never sent settings. */
  playerName(playerId: string): string {
    return this.snapshot(playerId)?.playerName ?? playerId;
  }

  /**
   * Uses up a proof and gives a new one for the step that follows, good only as
   * long as the old one. Null if the proof is used, expired, or refused.
   */
  exchange(proof: Proof, now: number): Proof | null {
    return this.#db
      .transaction(() => {
        prune(this.#db, now);
        if (!this.#sessions.acceptsProof(proof, now)) return null;
        this.#sessions.spend(proof);
        return { ...proof, nonce: crypto.randomUUID() };
      })
      .immediate();
  }

  /** Records a nonce. Returns false if it was already used. */
  useOnce(nonce: string, expiresAt: number, now: number): boolean {
    return this.#db
      .transaction(() => {
        prune(this.#db, now);
        return (
          this.#db.run(
            "INSERT OR IGNORE INTO login_nonces (nonce, expires_at) VALUES (?, ?)",
            [nonce, expiresAt],
          ).changes === 1
        );
      })
      .immediate();
  }

  /** For an incident: signs out everyone who signed in this way. */
  endSessionsFrom(kind: IdentityKind): number {
    return this.#sessions.endKind(kind);
  }

  /** The session's account and the identity that started it, for server use only. */
  session(token: string | undefined, now: number): Session | null {
    return this.#sessions.live(token, now);
  }

  /** Why this token's session was ended by a change to the account, if it was. */
  endReason(token: string | undefined, now: number): EndReason | null {
    return this.#sessions.endReason(token, now);
  }

  /** Notices waiting for players, oldest first, after the one named. */
  notices(after: string | undefined): Notice[] | null {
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
  noticeSeen(id: string): void {
    this.#db.run("DELETE FROM player_notices WHERE id = ?", [id]);
  }

  /** The Minecraft player on the session's account, whichever way it signed in. */
  playerForSession(token: string | undefined, now: number): string | null {
    const session = this.session(token, now);
    if (session === null) return null;
    const player = this.accounts
      .identities(session.accountId)
      .find(({ kind }) => kind === "minecraft");
    return player?.subject ?? null;
  }

  signOut(token: string): void {
    this.#sessions.end(token);
  }

  snapshot(playerId: string): Snapshot | null {
    const row = this.#db
      .query("SELECT data FROM snapshots WHERE player_id = ?")
      .get(playerId);
    if (row === null) return null;
    return Snapshot.parse(
      JSON.parse(z.object({ data: z.string() }).parse(row).data),
    );
  }

  replaceSnapshot(playerId: string, snapshot: Snapshot): void {
    this.#db.run(
      "INSERT INTO snapshots (player_id, data) VALUES (?, ?) ON CONFLICT(player_id) DO UPDATE SET data = excluded.data",
      [playerId, JSON.stringify(snapshot)],
    );
  }

  latest(playerId: string) {
    const rows = this.#db
      .query(`
      SELECT id, key, value, ack FROM changes
      WHERE seq IN (SELECT max(seq) FROM changes WHERE player_id = ? GROUP BY key)
    `)
      .all(playerId);
    return Object.fromEntries(
      rows.map((raw) => {
        const row = ChangeState.parse(raw);
        return [
          row.key,
          {
            id: row.id,
            value: SettingValue.parse(JSON.parse(row.value)),
            result:
              row.ack === null
                ? null
                : Acknowledgement.parse(JSON.parse(row.ack)),
          },
        ];
      }),
    );
  }

  /** Keeps everything `act` writes, or nothing if it throws. */
  together<Result>(act: () => Result): Result {
    return this.#db.transaction(act).immediate();
  }

  enqueue(playerId: string, change: NewChange): string | null {
    return this.#db
      .transaction(() => {
        if (
          this.snapshot(playerId)?.settings[change.key]?.status !== "available"
        )
          return null;
        const value = JSON.stringify(change.value);
        const existing = this.#db
          .query(`
        SELECT id, key, value, ack FROM changes WHERE player_id = ? AND key = ? ORDER BY seq DESC LIMIT 1
      `)
          .get(playerId, change.key);
        if (existing !== null) {
          const last = ChangeState.parse(existing);
          if (last.ack === null && last.value === value) return last.id;
        }
        const id = crypto.randomUUID();
        this.#db.run(
          "INSERT INTO changes (id, player_id, key, value) VALUES (?, ?, ?, ?)",
          [id, playerId, change.key, value],
        );
        return id;
      })
      .immediate();
  }

  changeSequence(id: string): number | null {
    const row = this.#db.query("SELECT seq FROM changes WHERE id = ?").get(id);
    return row === null
      ? null
      : z.object({ seq: z.int().positive() }).parse(row).seq;
  }

  pending(afterSequence = 0): Change[] {
    const rows = this.#db
      .query(`
      SELECT id, player_id AS playerId, key, value FROM changes
      WHERE seq > ?
        AND seq IN (SELECT min(seq) FROM changes WHERE ack IS NULL GROUP BY player_id, key)
      ORDER BY seq LIMIT 50
    `)
      .all(afterSequence);
    return rows.map((raw) => {
      const row = z
        .object({
          id: z.uuid(),
          playerId: PlayerId,
          key: z.string(),
          value: z.string(),
        })
        .parse(raw);
      const value: unknown = JSON.parse(row.value);
      return Change.parse({ ...row, value });
    });
  }

  acknowledge(
    id: string,
    ack: Acknowledgement,
  ): "ok" | "missing" | "conflict" | "invalid" {
    return this.#db
      .transaction(() => {
        const raw = this.#db
          .query("SELECT key, player_id, ack FROM changes WHERE id = ?")
          .get(id);
        if (raw === null) return "missing";
        const row = z
          .object({
            key: z.string(),
            player_id: PlayerId,
            ack: z.string().nullable(),
          })
          .parse(raw);
        const result = JSON.stringify(ack);
        if (row.ack !== null) return row.ack === result ? "ok" : "conflict";
        if (ack.status === "applied") {
          const definition = webSettings.get(row.key);
          if (definition === undefined || !accepts(definition, ack.value))
            return "invalid";
          this.#updateAppliedValue(row.player_id, row.key, ack.value);
        }
        this.#db.run("UPDATE changes SET ack = ? WHERE id = ?", [result, id]);
        return "ok";
      })
      .immediate();
  }

  #updateAppliedValue(
    playerId: string,
    key: string,
    value: SettingValue,
  ): void {
    const snapshot = this.snapshot(playerId);
    if (snapshot?.settings[key]?.status !== "available") return;
    this.replaceSnapshot(playerId, {
      ...snapshot,
      settings: { ...snapshot.settings, [key]: { status: "available", value } },
    });
  }
}
