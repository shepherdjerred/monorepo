import { z } from "zod";
import { PlayerId } from "#account/contract.ts";

/**
 * Someone's identity in one outside system. Each subject has exactly one
 * spelling, so the same person cannot be stored twice.
 */
export const Identity = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("minecraft"),
    subject: PlayerId.toLowerCase(),
  }),
  /** A Discord user ID. Private: never send it to a browser or another service. */
  z.strictObject({
    kind: z.literal("discord"),
    subject: z.string().regex(/^[1-9]\d{16,19}$/u),
  }),
  /** A XenForo user ID. */
  z.strictObject({
    kind: z.literal("forum"),
    subject: z.string().regex(/^[1-9]\d{0,9}$/u),
  }),
]);
export type Identity = z.infer<typeof Identity>;
export type IdentityKind = Identity["kind"];

/**
 * Evidence that someone controls an identity right now, such as a signed
 * sign-in link. The store checks its times, accepts it once, and refuses it
 * after a cutoff. The caller must check three things the store cannot see:
 * where the proof came from, that this browser asked for it, and that it was
 * asked for to do this. Without the last two, someone could be tricked into
 * proving an identity for another person's request.
 */
export const Proof = z.strictObject({
  nonce: z.string().min(1),
  identity: Identity,
  /** On the issuer's clock. */
  issuedAt: z.int(),
  /** On the issuer's clock. */
  expiresAt: z.int(),
  /** The Discord or forum username, so the person can recognize it. Untrusted. */
  username: z.string().optional(),
});
export type Proof = z.infer<typeof Proof>;
