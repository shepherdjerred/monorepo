import { z } from "zod";
import { readSigned } from "#account/server/auth.ts";
import type { Identity } from "#account/server/identity.ts";

export const FORUM_CALLBACK_PATH = "/login/forum/callback";
/** The forum's own limit on a pass. A longer one did not come from that code. */
const PASS_SECONDS = 60;
/** How far the forum's clock may be ahead of this one. */
const LEEWAY_SECONDS = 5;

/**
 * A username as it may be shown, or null if it has nothing to see or is too long.
 * The member chose it, so it is untrusted: characters nobody can see could hide
 * or reorder the words around it, and piled-up marks could cover them. Real
 * scripts put at most four marks on a letter.
 */
function shownName(username: string): string | null {
  if (!/^.{1,50}$/su.test(username)) return null;
  const name = username
    .replaceAll(/[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u{2800}]+/gu, " ")
    .replaceAll(/(\p{M}{4})\p{M}+/gu, "$1")
    .trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) ? name : null;
}

type Pass = {
  identity: Extract<Identity, { kind: "forum" }>;
  /** Null if it cannot be shown. Nothing may happen without a name to show. */
  username: string | null;
  state: string;
  nonce: string;
};

/**
 * The XenForo forum, which says who is signed in there with a signed pass. The
 * other end is `AccountSignIn` in packages/storm-forum.
 */
export class Forum {
  readonly origin: string;
  readonly #key: Uint8Array;
  readonly #claims;

  constructor(options: {
    passKey: string;
    origin: string;
    accountOrigin: string;
  }) {
    this.origin = options.origin;
    // The forum signs with the text of the key, not with bytes it encodes.
    this.#key = Buffer.from(options.passKey, "utf8");
    this.#claims = z.strictObject({
      iss: z.literal(options.origin),
      aud: z.literal(options.accountOrigin),
      /** The same key signs other messages, which must not work here. */
      purpose: z.literal("storm-account-login"),
      state: z.string().regex(/^[\w-]{43}$/u),
      nonce: z.string().regex(/^[0-9a-f]{32}$/u),
      sub: z.int().min(1).max(9_999_999_999),
      username: z.string(),
      iat: z.int(),
      exp: z.int(),
    });
  }

  /** Where the forum checks who is signed in, and comes back with a pass. */
  passUrl(state: string): string {
    return `${this.origin}/storm-account-pass/?state=${state}`;
  }

  /** Who a current pass names. The caller checks its state and that it is new. */
  readPass(pass: string | undefined, now: number): Pass | null {
    const claims = readSigned(this.#claims, pass, this.#key);
    return claims !== null &&
      claims.iat <= now + LEEWAY_SECONDS &&
      claims.exp > now &&
      claims.exp - claims.iat <= PASS_SECONDS
      ? {
          identity: { kind: "forum", subject: String(claims.sub) },
          username: shownName(claims.username),
          state: claims.state,
          nonce: claims.nonce,
        }
      : null;
  }
}
