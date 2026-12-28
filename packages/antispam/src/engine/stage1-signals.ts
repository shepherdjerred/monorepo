import {
  extractDomain,
  extractEmailAddress,
  getOrganizationalDomain,
  isSameOrSubdomain,
  parseAuthenticationResults,
  parseXSpamScore,
} from "./header-utils.ts";
import type {
  AliasClass,
  AntispamRule,
  IncomingEmail,
  PipelineContext,
  Stage1Result,
  Stage1RuleMatch,
} from "./types.ts";
import { detectUnicodeObfuscation } from "./unicode-detector.ts";

const PUBLIC_CONTACT_ALIASES = new Set([
  "contact@sjer.red",
  "hn@sjer.red",
  "github@sjer.red",
  "npm@sjer.red",
  "coffee@sjer.red",
]);
const AUTH_ONLY_MAGNET_ALIASES = new Set(["auth@sjer.red"]);
const LEGACY_DOMAINS = new Set([
  "live.com",
  "outlook.com",
  "gmail.com",
  "gatech.edu",
]);

function collectCandidateAddresses(
  deliveredTo: string | null | undefined,
  toAddresses: readonly string[],
  accountEmailAddress: string,
): string[] {
  const rawCandidates = [deliveredTo, ...toAddresses, accountEmailAddress];
  const result: string[] = [];
  for (const raw of rawCandidates) {
    const parsed = extractEmailAddress(raw);
    if (parsed !== null) {
      result.push(parsed);
    }
  }
  return result;
}

/** Classifies the recipient alias into risk buckets. */
export function classifyAlias(
  deliveredTo: string | null | undefined,
  toAddresses: readonly string[],
  accountEmailAddress: string,
): {
  readonly aliasClass: AliasClass;
  readonly deliveredToNormalized: string | null;
} {
  const candidates = collectCandidateAddresses(
    deliveredTo,
    toAddresses,
    accountEmailAddress,
  );
  const primary = candidates[0] ?? null;

  for (const addr of candidates) {
    if (PUBLIC_CONTACT_ALIASES.has(addr)) {
      return { aliasClass: "public_contact", deliveredToNormalized: addr };
    }
    if (AUTH_ONLY_MAGNET_ALIASES.has(addr)) {
      return { aliasClass: "auth_only_magnet", deliveredToNormalized: addr };
    }
  }

  for (const addr of candidates) {
    if (extractDomain(addr) === "sjer.red") {
      return { aliasClass: "service_dedicated", deliveredToNormalized: addr };
    }
  }

  for (const addr of candidates) {
    const domain = extractDomain(addr);
    if (domain !== null && LEGACY_DOMAINS.has(domain)) {
      return { aliasClass: "legacy_account", deliveredToNormalized: addr };
    }
  }

  return { aliasClass: "unknown", deliveredToNormalized: primary };
}

/**
 * Computes a normalized cross-alias spray fingerprint from the subject
 * (stripping `Re:`/`Fwd:`/`Fw:` prefixes) and sender organizational domain/token.
 */
export function computeSprayFingerprint(
  subject: string,
  fromAddress: string,
): string {
  let normalizedSubject = subject.trim().toLowerCase();
  let previous = "";
  while (previous !== normalizedSubject) {
    previous = normalizedSubject;
    normalizedSubject = normalizedSubject
      .replace(/^(?:re|fwd|fw)\s*:\s*/iu, "")
      .trim();
  }
  normalizedSubject = normalizedSubject
    .replaceAll(/[^\p{L}\p{N}\s]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

  const fromDomain = extractDomain(fromAddress);
  const brandToken =
    fromDomain === null
      ? fromAddress
          .trim()
          .toLowerCase()
          .replaceAll(/[^\p{L}\p{N}]+/gu, "")
      : getOrganizationalDomain(fromDomain);

  return `${brandToken}::${normalizedSubject}`;
}

function isRuleApplicableToAccount(
  rule: AntispamRule,
  accountId: string,
): boolean {
  if (!rule.enabled) {
    return false;
  }
  return (
    rule.scopeAccountId === null ||
    rule.scopeAccountId === undefined ||
    rule.scopeAccountId === accountId
  );
}

type RuleMatcher = (
  email: IncomingEmail,
  value: string,
  deliveredToNormalized: string | null,
) => boolean;

const RULE_MATCHERS: Readonly<Record<string, RuleMatcher>> = {
  from_address: (email, value) =>
    extractEmailAddress(email.fromAddress) === value,
  from: (email, value) => extractEmailAddress(email.fromAddress) === value,
  from_domain: (email, value) => {
    const fromDomain = extractDomain(email.fromAddress);
    return fromDomain !== null && isSameOrSubdomain(fromDomain, value);
  },
  delivered_to: (_email, value, deliveredTo) => deliveredTo === value,
  alias: (_email, value, deliveredTo) => deliveredTo === value,
  subject_contains: (email, value) =>
    email.subject.toLowerCase().includes(value),
  subject: (email, value) => email.subject.toLowerCase().includes(value),
  list_id: (email, value) =>
    email.listId?.toLowerCase().includes(value) ?? false,
};

/** Checks whether a deterministic rule matches the email. */
export function matchesRule(
  rule: AntispamRule,
  email: IncomingEmail,
  deliveredToNormalized: string | null,
): boolean {
  if (!isRuleApplicableToAccount(rule, email.accountId)) {
    return false;
  }
  const field = rule.matchField?.trim().toLowerCase() ?? "";
  const value = rule.matchValue?.trim().toLowerCase() ?? "";
  const matcher = RULE_MATCHERS[field];
  if (matcher === undefined || value.length === 0) {
    return false;
  }
  return matcher(email, value, deliveredToNormalized);
}

function findMatchingStage1Rule(
  rules: readonly AntispamRule[],
  email: IncomingEmail,
  deliveredToNormalized: string | null,
): Stage1RuleMatch | null {
  for (const rule of rules) {
    if (rule.kind !== "blocklist" && rule.kind !== "alias_quarantine") {
      continue;
    }
    if (matchesRule(rule, email, deliveredToNormalized)) {
      return {
        ruleId: rule.id,
        kind: rule.kind,
        action: rule.action,
        reason: `Matched ${rule.kind} rule (${rule.matchField ?? "unknown"}=${rule.matchValue ?? ""})`,
      };
    }
  }
  return null;
}

export async function evaluateStage1Signals(
  email: IncomingEmail,
  ctx: PipelineContext,
): Promise<Stage1Result> {
  const obfuscation = detectUnicodeObfuscation(email);
  const auth = parseAuthenticationResults(email.authenticationResults);
  const { aliasClass, deliveredToNormalized } = classifyAlias(
    email.deliveredTo,
    email.toAddresses,
    ctx.accountPolicy.emailAddress,
  );

  const fromDomain = extractDomain(obfuscation.normalizedFromAddress);
  const returnPathDomain = extractDomain(email.returnPath);
  const replyToDomain = extractDomain(email.replyTo);

  const returnPathMismatch =
    fromDomain !== null &&
    returnPathDomain !== null &&
    getOrganizationalDomain(fromDomain) !==
      getOrganizationalDomain(returnPathDomain);

  const replyToMismatch =
    fromDomain !== null &&
    replyToDomain !== null &&
    getOrganizationalDomain(fromDomain) !==
      getOrganizationalDomain(replyToDomain);

  const xSpamScore = parseXSpamScore(email.xSpamHeadersJson);

  const sprayFingerprint = computeSprayFingerprint(
    obfuscation.normalizedSubject,
    obfuscation.normalizedFromAddress,
  );
  const existingHits = await ctx.getSprayHits(
    sprayFingerprint,
    deliveredToNormalized,
  );
  const distinctAliases = new Set<string>();
  for (const hit of existingHits) {
    const normalized = extractEmailAddress(hit) ?? hit.trim().toLowerCase();
    if (normalized.length > 0) {
      distinctAliases.add(normalized);
    }
  }
  if (deliveredToNormalized !== null) {
    distinctAliases.add(deliveredToNormalized);
  }
  const sprayDistinctAliases = distinctAliases.size;
  const crossAliasSpray = sprayDistinctAliases >= 2;
  const matchedRule = findMatchingStage1Rule(
    ctx.rules,
    email,
    deliveredToNormalized,
  );

  return {
    auth,
    aliasClass,
    deliveredToNormalized,
    fromDomain,
    returnPathMismatch,
    replyToMismatch,
    xSpamScore,
    sprayFingerprint,
    sprayDistinctAliases,
    crossAliasSpray,
    obfuscation,
    matchedRule,
  };
}
