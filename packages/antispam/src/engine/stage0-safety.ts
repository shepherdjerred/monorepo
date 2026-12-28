import type { IncomingEmail, PipelineContext, Stage0Result } from "./types.ts";
import {
  extractDomain,
  extractEmailAddress,
  isSameOrSubdomain,
  parseAuthenticationResults,
} from "./header-utils.ts";
import { classifyAlias, matchesRule } from "./stage1-signals.ts";
import { detectUnicodeObfuscation } from "./unicode-detector.ts";

export const VERIFIED_SERVICE_DOMAINS: readonly string[] = [
  "github.com",
  "npmjs.com",
  "indielogin.com",
  "schwab.com",
  "robinhood.com",
  "usaa.com",
  "gatech.edu",
  "apple.com",
  "amazon.com",
  "sofi.org",
  "sofi.com",
  "venmo.com",
  "citi.com",
  "chase.com",
  "americanexpress.com",
  "stripe.com",
  "openai.com",
  "anthropic.com",
  "google.com",
  "microsoft.com",
];

function findVerifiedServiceDomain(fromDomain: string): string | null {
  for (const serviceDomain of VERIFIED_SERVICE_DOMAINS) {
    if (isSameOrSubdomain(fromDomain, serviceDomain)) {
      return serviceDomain;
    }
  }
  return null;
}

function checkVerifiedServiceDomain(email: IncomingEmail): Stage0Result {
  const fromDomain = extractDomain(email.fromAddress);
  if (fromDomain === null) {
    return { bypassed: false };
  }

  const matchedServiceDomain = findVerifiedServiceDomain(fromDomain);
  if (matchedServiceDomain === null) {
    return { bypassed: false };
  }

  const auth = parseAuthenticationResults(email.authenticationResults);

  const dkimAlignedPass =
    auth.dkim === "pass" &&
    (auth.dkimDomains.some((dkimDomain) =>
      isSameOrSubdomain(dkimDomain, matchedServiceDomain),
    ) ||
      (auth.dkimDomains.length === 0 && auth.dmarc === "pass"));

  const returnPathDomain = extractDomain(email.returnPath);
  const effectiveSpfDomain = auth.spfDomain ?? returnPathDomain;
  const spfAlignedPass =
    auth.spf === "pass" &&
    effectiveSpfDomain !== null &&
    isSameOrSubdomain(effectiveSpfDomain, matchedServiceDomain);

  if (dkimAlignedPass || spfAlignedPass) {
    const mechanism = dkimAlignedPass ? "dkim=pass" : "spf=pass";
    return {
      bypassed: true,
      reason: "verified_service_domain",
      detail: `Verified service domain ${matchedServiceDomain} (${mechanism})`,
    };
  }

  return { bypassed: false };
}

function checkAllowlistRules(
  email: IncomingEmail,
  ctx: PipelineContext,
): Stage0Result {
  const { deliveredToNormalized } = classifyAlias(
    email.deliveredTo,
    email.toAddresses,
    ctx.accountPolicy.emailAddress,
  );
  for (const rule of ctx.rules) {
    if (
      rule.kind === "allowlist" &&
      matchesRule(rule, email, deliveredToNormalized)
    ) {
      return {
        bypassed: true,
        reason: "allowlist",
        detail: `Matched allowlist rule (${rule.matchField ?? "unknown"}=${rule.matchValue ?? ""})`,
        matchedRuleId: rule.id,
      };
    }
  }
  return { bypassed: false };
}

/**
 * Stage 0: Verified Safety Bypass ONLY.
 *
 * Bypasses classification strictly for:
 * 1. Explicitly rescued messages (`RescuedMessage`).
 * 2. Explicit enabled `allowlist` rules.
 * 3. Known `Sent` recipients or replied threads (`In-Reply-To` / `References`).
 * 4. Cryptographically verified (`dkim=pass` with aligned domain, or `spf=pass`
 *    with aligned domain) mail from known verified service domains.
 *
 * NEVER bypasses based on subject keywords (e.g. "account suspended",
 * "phone number change", "security alert") when domain authentication fails or
 * is unaligned.
 */
export async function evaluateStage0Safety(
  email: IncomingEmail,
  ctx: PipelineContext,
): Promise<Stage0Result> {
  if (await ctx.isRescued(email.id)) {
    return {
      bypassed: true,
      reason: "rescued",
      detail: "Message was previously rescued by user",
    };
  }

  const allowlistResult = checkAllowlistRules(email, ctx);
  if (allowlistResult.bypassed) {
    return allowlistResult;
  }

  const auth = parseAuthenticationResults(email.authenticationResults);
  const authFailed =
    auth.spf === "fail" || auth.dkim === "fail" || auth.dmarc === "fail";
  const obfuscation = detectUnicodeObfuscation(email);
  const normalizedFrom = extractEmailAddress(email.fromAddress);
  const normalizedSelf = ctx.accountPolicy.emailAddress.trim().toLowerCase();
  const isSelfSpoof =
    normalizedFrom !== null &&
    normalizedFrom === normalizedSelf &&
    auth.dkim !== "pass" &&
    auth.spf !== "pass";

  const canTrustSentRecipient =
    !authFailed && !obfuscation.hasObfuscation && !isSelfSpoof;
  if (
    canTrustSentRecipient &&
    (await ctx.isSentRecipient(email.accountId, email.fromAddress))
  ) {
    return {
      bypassed: true,
      reason: "sent_or_thread",
      detail: "Sender is a known Sent recipient",
    };
  }

  if (
    await ctx.isRepliedThread(
      email.accountId,
      email.inReplyTo,
      email.referencesHeader,
    )
  ) {
    return {
      bypassed: true,
      reason: "sent_or_thread",
      detail: "Message belongs to a replied thread",
    };
  }

  return checkVerifiedServiceDomain(email);
}
