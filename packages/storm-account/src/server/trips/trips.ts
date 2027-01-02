import { TRPCError } from "@trpc/server";
import type { Context } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import {
  LOGIN_TTL_SECONDS,
  SESSION_OPTIONS,
  setPrivate,
} from "#account/server/auth.ts";
import type { Proof } from "#account/server/identity.ts";
import type { AccountStore } from "#account/server/store.ts";
import {
  NetworkThrottle,
  TripThrottle,
  networksOf,
} from "#account/server/throttle.ts";
import {
  ATTEMPT_COOKIE,
  Attempts,
  proofNonceOf,
  stateOf,
  usedNonceOf,
  verifierOf,
  type Attempt,
  type Intent,
  type Provider,
} from "./attempts.ts";
import { DISCORD_ISSUER, DiscordError, type Discord } from "./discord.ts";
import type { Forum } from "./forum.ts";

/** What someone brought back. The attempt says what it may be used for. */
type Arrival = { attempt: Attempt; proof: Proof };
/** That, or why there is nothing. */
export type TripResult =
  | Arrival
  | "expired"
  | "cancelled"
  | "failed"
  | "busy"
  | "forum-name";

/** Sending a browser to Discord or the forum, and reading what it brings back. */
export class Trips {
  readonly #discord: Discord | null;
  readonly #forum: Forum | undefined;
  readonly #report: (error: unknown) => void;
  readonly #store: AccountStore;
  readonly #now: () => number;
  readonly #attempts = new Attempts();
  readonly #discordLimit = new TripThrottle();
  /**
   * Of its own, so a flood of Discord trips cannot stop these. There is no limit
   * for everyone together, which would let one person stop everybody.
   */
  readonly #forumLimit = new NetworkThrottle();
  #reportedMissingSecret = false;

  constructor(options: {
    discord: Discord | null;
    forum: Forum | undefined;
    report: (error: unknown) => void;
    store: AccountStore;
    now: () => number;
  }) {
    this.#discord = options.discord;
    this.#forum = options.forum;
    this.#report = options.report;
    this.#store = options.store;
    this.#now = options.now;
  }

  async fromDiscord(c: Context, discord: Discord): Promise<TripResult> {
    const now = this.#now();
    const attempt = this.#attempts.read(
      "discord",
      getCookie(c, ATTEMPT_COOKIE),
      c.req.query("state"),
      now,
    );
    // Keep the cookie: a link from another site must not cancel a real trip.
    if (attempt === null) return "expired";
    // Nothing follows from a cancelled trip, so there is no state to use up.
    if (c.req.query("error") === "access_denied") {
      deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
      return "cancelled";
    }
    // Before the state is used up, so a flood writes nothing either.
    if (!this.#discordLimit.take(networksOf(c), now)) return "busy";
    deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
    // Before anything slow, so a repeat cannot run alongside this one.
    if (!this.#store.useOnce(usedNonceOf(attempt), attempt.expiresAt, now))
      return "expired";
    if (c.req.query("iss") !== DISCORD_ISSUER) return "failed";
    const code = c.req.query("code");
    if (code === undefined || !/^[\w.-]{1,512}$/u.test(code)) return "failed";

    let proof: Proof;
    try {
      const user = await discord.userFor(code, verifierOf(attempt));
      proof = {
        ...user,
        nonce: proofNonceOf(attempt),
        // Discord does not say when. The start is the safe answer: whatever
        // refuses older proofs refuses everything begun before it.
        issuedAt: attempt.expiresAt - LOGIN_TTL_SECONDS,
        expiresAt: attempt.expiresAt,
      };
    } catch (error) {
      if (!(error instanceof DiscordError)) throw error;
      // Reporting a refused code would let anyone fill the error log.
      if (error.reason !== "refused-code") this.#report(error);
      return error.reason === "busy" ? "busy" : "failed";
    }
    return { attempt, proof };
  }

  /**
   * The pass is read before anything is used up. So a pass from elsewhere, which
   * anyone can send a browser to, writes nothing and cancels no real trip.
   */
  fromForum(c: Context, forum: Forum): TripResult {
    const now = this.#now();
    const pass = forum.readPass(c.req.query("pass"), now);
    const attempt = this.#attempts.read(
      "forum",
      getCookie(c, ATTEMPT_COOKIE),
      pass?.state,
      now,
    );
    if (pass === null || attempt === null) return "expired";
    // Before the state is used up, so a flood writes nothing either.
    if (!this.#forumLimit.take(networksOf(c), now)) return "busy";
    deleteCookie(c, ATTEMPT_COOKIE, SESSION_OPTIONS);
    for (const nonce of [usedNonceOf(attempt), `forum-pass:${pass.nonce}`])
      if (!this.#store.useOnce(nonce, attempt.expiresAt, now)) return "expired";
    if (pass.username === null) return "forum-name";
    // As for Discord, from the start of the trip. The forum gave the pass after
    // that, but its clock can be behind, and what it cuts off is by its own clock.
    const issuedAt = Math.min(
      attempt.expiresAt - LOGIN_TTL_SECONDS,
      pass.issuedAt,
    );
    const proof = {
      identity: pass.identity,
      username: pass.username,
      nonce: proofNonceOf(attempt),
      issuedAt,
      expiresAt: issuedAt + LOGIN_TTL_SECONDS,
    };
    return { attempt, proof };
  }

  toDiscord(
    intent: Intent,
    prompt: "none" | "consent",
    headers: Headers,
  ): { url: string } {
    if (this.#discord === null) {
      // Once for each process, because anyone can ask again and again.
      if (!this.#reportedMissingSecret)
        this.#report(new Error("The Discord client secret is not set"));
      this.#reportedMissingSecret = true;
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Discord sign-in is not available right now.",
      });
    }
    const attempt = this.#begin("discord", intent, headers);
    return {
      url: this.#discord.authorizeUrl({
        state: stateOf(attempt),
        verifier: verifierOf(attempt),
        prompt,
      }),
    };
  }

  toForum(intent: Intent, headers: Headers): { url: string } {
    // Its procedures are only served while there is a key.
    if (this.#forum === undefined)
      throw new Error("The forum pass key is not set");
    return {
      url: this.#forum.passUrl(stateOf(this.#begin("forum", intent, headers))),
    };
  }

  #begin(provider: Provider, intent: Intent, headers: Headers): Attempt {
    const now = this.#now();
    const { attempt, cookie } = this.#attempts.start(provider, intent, now);
    setPrivate(headers, ATTEMPT_COOKIE, cookie, LOGIN_TTL_SECONDS);
    return attempt;
  }
}
