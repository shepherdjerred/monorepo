import { z } from "zod/v4";

/** Toolkit's login failures that only a person can clear. */
export const PromotionSignInReasonSchema = z.enum([
  "captcha",
  "mfa",
  "verification-required",
  "bad-credentials",
  "account-restricted",
  "session-expired",
]);
export type PromotionSignInReason = z.infer<typeof PromotionSignInReasonSchema>;

const EXPLANATIONS: Record<PromotionSignInReason, string> = {
  captcha: "Discord asked for a captcha",
  mfa: "Discord asked for a second factor",
  "verification-required":
    "Discord wants the login confirmed by email or phone",
  "bad-credentials": "Discord rejected the stored email or password",
  "account-restricted": "Discord disabled or suspended the account",
  "session-expired": "Discord no longer accepts the saved session",
};

export function promotionSignInNotice(reason: PromotionSignInReason): string {
  return `Jerred: sign in to the outreach Discord account (the.storm.mc) and save a new session. ${EXPLANATIONS[reason]}`;
}
