import { createHmac, randomBytes, randomInt } from "node:crypto";
import {
  readConnect,
  readLogin,
  sessionHash,
  sessionToken,
} from "#account/server/auth.ts";
import type { Proof } from "#account/server/identity.ts";
import type { AccountStore } from "#account/server/store.ts";
import { GuessThrottle, Throttle } from "#account/server/throttle.ts";

/** A code dies with the link it stands for, and that link may not last longer. */
export const CODE_TTL_SECONDS = 5 * 60;

/** No vowels, so no words, and nothing that looks like another one here. */
const ALPHABET = "34679CDFHJKMNPQRTVWXY";
const LENGTH = 9;

/**
 * Both kinds for each of the 20 players who fit on the server. More live codes
 * make a guess likelier to hit one. With this many, and ten guesses a second
 * without a break, a hit takes about 63 years.
 */
export const MAX_CODES = 40;

type CodeKind = "sign-in" | "connect";
type CodeOutcome = "issued" | "right" | "wrong" | "limited";

type Entry = { kind: CodeKind; proof: Proof };
type Issued =
  | { status: "issued"; code: string; expiresAt: number }
  | { status: "invalid" | "off" | "busy" | "full" };
type Used = { status: "right"; proof: Proof } | { status: "wrong" | "limited" };

/**
 * Short codes for players who cannot open a link from the game, such as those on
 * Bedrock Edition. Each stands for one signed link, and typing it does what
 * opening that link would do.
 *
 * They are held in memory, so a restart cancels them. That relies on there being
 * one replica. Only a keyed hash of a code is kept, never the code or the link.
 */
export class Codes {
  readonly #key = randomBytes(32);
  readonly #codes = new Map<string, Entry>();
  /** Codes that were right and wait for "Sign in as X?", by player. */
  readonly #questions = new Map<string, { hash: string; proof: Proof }>();
  readonly #requests = new Throttle({
    burst: 5,
    seconds: 30,
    maxCallers: 2000,
  });
  readonly #guesses = new GuessThrottle();
  readonly #store: AccountStore;
  readonly #linkKey: Uint8Array;
  readonly #enabled: Record<CodeKind, () => Promise<boolean>>;
  readonly #now: () => number;
  readonly #count: ((outcome: CodeOutcome) => void) | undefined;

  constructor(options: {
    store: AccountStore;
    linkKey: Uint8Array;
    enabled: Record<CodeKind, () => Promise<boolean>>;
    now: () => number;
    count?: (outcome: CodeOutcome) => void;
  }) {
    this.#store = options.store;
    this.#linkKey = options.linkKey;
    this.#enabled = options.enabled;
    this.#now = options.now;
    this.#count = options.count;
  }

  /**
   * Turns a signed link into a code, and cancels the player's older one of the
   * same kind. The player and the kind come from the link alone.
   */
  async issue(link: string): Promise<Issued> {
    const entry = this.#entryOf(link);
    if (entry === null) return { status: "invalid" };
    if (!(await this.#enabled[entry.kind]())) return { status: "off" };
    const now = this.#now();
    const { proof, kind } = entry;
    const player = proof.identity.subject;
    if (!this.#requests.allows(player, now)) return { status: "busy" };
    this.#requests.record(player, now);
    for (const [hash, held] of this.#codes) {
      const replaced =
        held.kind === kind && held.proof.identity.subject === player;
      if (replaced || held.proof.expiresAt <= now) this.#codes.delete(hash);
    }
    if (kind === "sign-in") this.#questions.delete(player);
    if (this.#codes.size >= MAX_CODES) return { status: "full" };
    const code = Array.from(
      { length: LENGTH },
      () => ALPHABET[randomInt(ALPHABET.length)],
    ).join("");
    this.#codes.set(this.#hash(kind, code), entry);
    this.#count?.("issued");
    return {
      status: "issued",
      code: code.replaceAll(/.{3}(?=.)/gu, "$&-"),
      expiresAt: proof.expiresAt,
    };
  }

  /**
   * Uses up a code. It never waits, so two tries cannot share one. Read flags
   * before calling it. Every try counts, and the answer never says why it was
   * wrong. A network over its limit learns nothing, even with the right code.
   */
  use(kind: CodeKind, typed: string, networks: readonly string[]): Used {
    const now = this.#now();
    if (!this.#guesses.take(networks, now)) {
      this.#count?.("limited");
      return { status: "limited" };
    }
    const hash = this.#hash(
      kind,
      typed.toUpperCase().replaceAll(/[\s-]/gu, ""),
    );
    const entry = this.#codes.get(hash);
    this.#codes.delete(hash);
    const proof =
      entry === undefined ? null : this.#store.exchange(entry.proof, now);
    this.#count?.(proof === null ? "wrong" : "right");
    return proof === null ? { status: "wrong" } : { status: "right", proof };
  }

  /** Holds a right code until the person says yes. The secret goes in a cookie. */
  ask(proof: Proof): string {
    const now = this.#now();
    for (const [player, held] of this.#questions)
      if (held.proof.expiresAt <= now) this.#questions.delete(player);
    const secret = sessionToken();
    this.#questions.set(proof.identity.subject, {
      hash: sessionHash(secret),
      proof,
    });
    return secret;
  }

  /** The proof this browser was asked about, once. */
  answer(secret: string | undefined): Proof | null {
    if (secret === undefined) return null;
    const hash = sessionHash(secret);
    for (const [player, held] of this.#questions)
      if (held.hash === hash) {
        this.#questions.delete(player);
        return held.proof;
      }
    return null;
  }

  /** Cancels every code and open question. The game calls it when it is off. */
  drop(): void {
    this.#codes.clear();
    this.#questions.clear();
  }

  #entryOf(link: string): Entry | null {
    const now = this.#now();
    const signIn = readLogin(link, this.#linkKey, now);
    const claims = signIn ?? readConnect(link, this.#linkKey, now);
    if (
      claims === null ||
      claims.expiresAt - claims.issuedAt > CODE_TTL_SECONDS
    )
      return null;
    return {
      kind: signIn === null ? "connect" : "sign-in",
      proof: {
        nonce: claims.nonce,
        issuedAt: claims.issuedAt,
        expiresAt: claims.expiresAt,
        identity: { kind: "minecraft", subject: claims.playerId.toLowerCase() },
      },
    };
  }

  #hash(kind: CodeKind, code: string): string {
    return createHmac("sha256", this.#key)
      .update(`${kind}:${code}`)
      .digest("base64url");
  }
}
