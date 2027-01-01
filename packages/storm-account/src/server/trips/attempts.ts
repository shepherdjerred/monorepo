import { createHash, createHmac, randomBytes } from "node:crypto";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import { z } from "zod";
import { LOGIN_TTL_SECONDS } from "#account/server/auth.ts";

export const ATTEMPT_COOKIE = "__Host-storm-attempt";

const common = {
  /** Who it goes to. The other one's callback refuses it. */
  provider: z.enum(["discord", "forum"]),
  secret: z.string().regex(/^[\w-]{43}$/u),
  expiresAt: z.int(),
};
/** What the callback may do. The intent never comes from the URL. */
const Attempt = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("sign-in"), ...common }),
  /** Take the forum user that comes back off whatever account holds it. */
  z.strictObject({ intent: z.literal("remove-forum"), ...common }),
  /** Prove an identity for a change, named by its browser secret's hash. */
  z.strictObject({
    intent: z.literal("prove"),
    change: z.string(),
    ...common,
  }),
]);
export type Attempt = z.infer<typeof Attempt>;
export type Provider = Attempt["provider"];
export type Intent =
  | { intent: "sign-in" | "remove-forum" }
  | { intent: "prove"; change: string };

/** A value made from an attempt's secret, which does not reveal the secret. */
function derive(purpose: string, { secret }: Attempt): string {
  return createHash("sha256")
    .update(`${purpose}:${secret}`)
    .digest("base64url");
}

/** The OAuth `state`. It passes through URLs, so it must not be the secret. */
export const stateOf = (attempt: Attempt) => derive("state", attempt);
/** The PKCE verifier. Only this server and the browser's cookie can make it. */
export const verifierOf = (attempt: Attempt) => derive("verifier", attempt);
/** The nonce that marks the state used. */
export const usedNonceOf = (attempt: Attempt) => derive("used", attempt);
/** The nonce of the proof the attempt produces. */
export const proofNonceOf = (attempt: Attempt) => derive("proof", attempt);

/**
 * Trips to Discord or the forum, each kept in a signed cookie in the browser that began it.
 *
 * Nothing is stored when one starts, so strangers cannot fill the database. The
 * caller must record `usedNonceOf` before it acts, which makes a state work once.
 *
 * The key is random for each process and never stored. A restart therefore ends
 * the trips in progress, and those people start again.
 */
export class Attempts {
  readonly #key = randomBytes(32);

  start(provider: Provider, intent: Intent, now: number) {
    const attempt: Attempt = {
      ...intent,
      provider,
      secret: randomBytes(32).toString("base64url"),
      expiresAt: now + LOGIN_TTL_SECONDS,
    };
    const payload = Buffer.from(JSON.stringify(attempt)).toString("base64url");
    return { attempt, cookie: `${payload}.${this.#sign(payload)}` };
  }

  /** The current attempt this cookie holds, if `state` belongs to it. */
  read(
    provider: Provider,
    cookie: string | undefined,
    state: string | undefined,
    now: number,
  ): Attempt | null {
    const match = /^([\w-]{1,400})\.([\w-]{43})$/u.exec(cookie ?? "");
    const payload = match?.[1];
    const signature = match?.[2];
    if (payload === undefined || signature === undefined) return null;
    if (!constantTimeEqual(signature, this.#sign(payload))) return null;
    // Only this process signs, so a payload that does not parse is a bug.
    const attempt = Attempt.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return state !== undefined &&
      attempt.provider === provider &&
      attempt.expiresAt > now &&
      constantTimeEqual(state, stateOf(attempt))
      ? attempt
      : null;
  }

  #sign(payload: string): string {
    return createHmac("sha256", this.#key).update(payload).digest("base64url");
  }
}
