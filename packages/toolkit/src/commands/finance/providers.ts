import { z } from "zod";

export const FINANCES_AUTOMATION_VAULT = "Finances-Automation" as const;

const FinanceProviderIdSchema = z.enum([
  "simplefin",
  "snaptrade",
  "teller",
  "costco",
  "fidelity",
  "robinhood",
  "usaa",
  "nordstrom",
  "synchrony",
  "capone",
  "citi",
  "audi",
  "edfinancial",
]);
export type FinanceProviderId = z.infer<typeof FinanceProviderIdSchema>;
const FORBIDDEN_FIELDS = new Set(
  "password,bank_password,totp,totp_seed,otp_secret,mfa_seed,okta,okta_token,okta_cookie,sso_cookie,work_sso".split(
    ",",
  ),
);
const FORBIDDEN_KEY_PATTERN =
  /(?:^|[_-])(?:password|passwd|pwd|totp|otp[_-]?secret|mfa[_-]?seed|okta|work[_-]?sso|sso[_-]?cookie)(?:$|[_-])/iu;
const FORBIDDEN_SUMMARY = [
  "raw bank passwords",
  "TOTP/MFA seeds",
  "work Okta/SSO credentials",
] as const;

export type FinanceProviderSpec = {
  readonly id: FinanceProviderId;
  readonly displayName: string;
  readonly credentialClass:
    | "class0_readonly_token"
    | "class1_oauth_refresh"
    | "class2_session_cookie";
  readonly vault: typeof FINANCES_AUTOMATION_VAULT;
  readonly itemTitle: string;
  readonly fieldLabel: string;
  readonly loginUrl: string;
  readonly requiresLocalBrowser: boolean;
  readonly instructions: readonly string[];
  readonly forbiddenCredentials: readonly string[];
};

function s(
  id: FinanceProviderId,
  displayName: string,
  host: string,
  m: "oauth" | "cookie" | "access_url" | "user_secret" | "access_token",
): FinanceProviderSpec {
  const isTok = m !== "oauth" && m !== "cookie";
  const field = isTok ? m : m === "oauth" ? "refresh_token" : "session_bundle";
  const credentialClass = isTok
    ? "class0_readonly_token"
    : m === "oauth"
      ? "class1_oauth_refresh"
      : "class2_session_cookie";
  const slug = isTok
    ? field.replaceAll("_", "-")
    : m === "oauth"
      ? "oauth-refresh"
      : "session-bundle";
  return {
    id,
    displayName,
    credentialClass,
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: `finance-${id}-${slug}`,
    fieldLabel: field,
    loginUrl: `https://${host}`,
    requiresLocalBrowser: !isTok,
    instructions: isTok
      ? [
          `Generate a read-only ${displayName} ${field} in your account portal.`,
          `Store ONLY the read-only ${field} in ${FINANCES_AUTOMATION_VAULT}; never enter bank passwords or TOTP seeds.`,
        ]
      : [
          "Complete interactive MFA login on your personal MacBook browser.",
          `Provide ONLY the ${m === "oauth" ? "OAuth refresh token" : "short-lived session cookie bundle"}; never enter your ${displayName} password or MFA/TOTP seed.`,
        ],
    forbiddenCredentials: FORBIDDEN_SUMMARY,
  };
}

export const FINANCE_PROVIDERS: Readonly<
  Record<FinanceProviderId, FinanceProviderSpec>
> = {
  simplefin: s(
    "simplefin",
    "SimpleFIN Bridge",
    "beta-bridge.simplefin.org/my-account",
    "access_url",
  ),
  snaptrade: s("snaptrade", "SnapTrade", "app.snaptrade.com/", "user_secret"),
  teller: s("teller", "Teller", "teller.io/", "access_token"),
  fidelity: s(
    "fidelity",
    "Fidelity",
    "digital.fidelity.com/prgw/digital/login/full-page",
    "oauth",
  ),
  robinhood: s("robinhood", "Robinhood", "robinhood.com/login", "oauth"),
  usaa: s("usaa", "USAA", "www.usaa.com/my/logon", "oauth"),
  capone: s(
    "capone",
    "Capital One",
    "verified.capitalone.com/auth/signin",
    "oauth",
  ),
  citi: s("citi", "Citi", "online.citi.com/US/login.do", "oauth"),
  costco: s("costco", "Costco", "www.costco.com/LogonForm", "cookie"),
  nordstrom: s(
    "nordstrom",
    "Nordstrom",
    "www.nordstromcard.com/login",
    "cookie",
  ),
  synchrony: s(
    "synchrony",
    "Synchrony",
    "www.mysynchrony.com/mysyf/home.html",
    "cookie",
  ),
  audi: s("audi", "Audi Financial Services", "www.audifs.com/", "cookie"),
  edfinancial: s(
    "edfinancial",
    "Edfinancial",
    "edfinancial.studentaid.gov/",
    "cookie",
  ),
};

export function listFinanceProviders(): readonly FinanceProviderSpec[] {
  return Object.values(FINANCE_PROVIDERS);
}

export function getFinanceProvider(
  id: string | undefined,
): FinanceProviderSpec | undefined {
  if (id === undefined) return undefined;
  const parsed = FinanceProviderIdSchema.safeParse(id.trim().toLowerCase());
  return parsed.success ? FINANCE_PROVIDERS[parsed.data] : undefined;
}

export function isForbiddenCredentialKey(key: string): boolean {
  const k = key.trim().toLowerCase();
  return FORBIDDEN_FIELDS.has(k) || FORBIDDEN_KEY_PATTERN.test(k);
}

export function assertVaultIsolation(spec: {
  readonly id: string;
  readonly vault: string;
  readonly fieldLabel: string;
}): void {
  if (spec.vault !== FINANCES_AUTOMATION_VAULT) {
    throw new Error(
      `Vault isolation violation: provider '${spec.id}' must target '${FINANCES_AUTOMATION_VAULT}', got '${spec.vault}'.`,
    );
  }
  if (isForbiddenCredentialKey(spec.fieldLabel)) {
    throw new Error(
      `Credential policy violation: provider '${spec.id}' declares forbidden field '${spec.fieldLabel}'.`,
    );
  }
}

export function assertSafeCredentialPayload(rawPayload: string): void {
  const trimmed = rawPayload.trim();
  if (trimmed.length === 0)
    throw new Error("Credential payload cannot be empty.");
  if (/^otpauth:\/\//iu.test(trimmed))
    throw new Error(
      "Refusing credential payload: TOTP/MFA seeds (otpauth://) are forbidden.",
    );
  if (/okta\.com|oktapreview\.com/iu.test(trimmed))
    throw new Error(
      "Refusing credential payload: work Okta/SSO credentials are forbidden.",
    );
  if (!trimmed.startsWith("{")) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return;
  for (const key of Object.keys(parsed)) {
    if (isForbiddenCredentialKey(key)) {
      throw new Error(
        `Refusing credential payload: forbidden field '${key}' is not allowed in ${FINANCES_AUTOMATION_VAULT}.`,
      );
    }
  }
}

export function redactSecrets(
  text: string,
  secretValues: readonly string[] = [],
): string {
  let result = text;
  for (const secret of secretValues) {
    if (secret.length > 0) result = result.split(secret).join("[REDACTED]");
  }
  return result
    .replaceAll(/(Bearer\s+)[^\s"']+/giu, "$1[REDACTED]")
    .replaceAll(
      /((?:access_token|refresh_token|session_bundle|user_secret|access_url|password|cookie|authorization|token)\s*[:=]\s*)[^\s"',;]+/giu,
      "$1[REDACTED]",
    );
}
