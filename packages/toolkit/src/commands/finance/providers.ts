import { z } from "zod";

/**
 * Dedicated 1Password vault for personal-finance automation credentials.
 * Hardcoded to prevent accidental reads/writes against general homelab vaults.
 */
export const FINANCES_AUTOMATION_VAULT = "Finances-Automation" as const;

export const CredentialClassSchema = z.enum([
  "class0_readonly_token",
  "class1_oauth_refresh",
  "class2_session_cookie",
]);
export type CredentialClass = z.infer<typeof CredentialClassSchema>;

export const FinanceProviderIdSchema = z.enum([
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

export const FORBIDDEN_CREDENTIAL_FIELDS = [
  "password",
  "bank_password",
  "totp",
  "totp_seed",
  "otp_secret",
  "mfa_seed",
  "okta",
  "okta_token",
  "okta_cookie",
  "sso_cookie",
  "work_sso",
] as const;

const FORBIDDEN_KEY_PATTERN =
  /(?:^|[_-])(?:password|passwd|pwd|totp|otp[_-]?secret|mfa[_-]?seed|okta|work[_-]?sso|sso[_-]?cookie)(?:$|[_-])/iu;

const FORBIDDEN_FIELD_SET = new Set<string>(FORBIDDEN_CREDENTIAL_FIELDS);

const FORBIDDEN_CREDENTIAL_SUMMARY = [
  "raw bank passwords",
  "TOTP/MFA seeds",
  "work Okta/SSO credentials",
] as const;

export type FinanceProviderSpec = {
  readonly id: FinanceProviderId;
  readonly displayName: string;
  readonly credentialClass: CredentialClass;
  readonly vault: typeof FINANCES_AUTOMATION_VAULT;
  readonly itemTitle: string;
  readonly fieldLabel: string;
  readonly loginUrl: string;
  readonly requiresLocalBrowser: boolean;
  readonly instructions: readonly string[];
  readonly forbiddenCredentials: readonly string[];
};

export const FINANCE_PROVIDERS: Readonly<
  Record<FinanceProviderId, FinanceProviderSpec>
> = {
  simplefin: {
    id: "simplefin",
    displayName: "SimpleFIN Bridge",
    credentialClass: "class0_readonly_token",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-simplefin-access-url",
    fieldLabel: "access_url",
    loginUrl: "https://beta-bridge.simplefin.org/my-account",
    requiresLocalBrowser: false,
    instructions: [
      "Generate a read-only SimpleFIN Bridge setup token or access URL from your SimpleFIN Bridge account.",
      "Paste ONLY the read-only access URL/token; never enter bank passwords or TOTP seeds.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  snaptrade: {
    id: "snaptrade",
    displayName: "SnapTrade",
    credentialClass: "class0_readonly_token",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-snaptrade-user-secret",
    fieldLabel: "user_secret",
    loginUrl: "https://app.snaptrade.com/",
    requiresLocalBrowser: false,
    instructions: [
      "Complete brokerage linking in the SnapTrade portal and copy the read-only user secret.",
      "Store ONLY the SnapTrade user secret in Finances-Automation; never store brokerage passwords.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  teller: {
    id: "teller",
    displayName: "Teller",
    credentialClass: "class0_readonly_token",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-teller-access-token",
    fieldLabel: "access_token",
    loginUrl: "https://teller.io/",
    requiresLocalBrowser: false,
    instructions: [
      "Enroll your bank via Teller Connect on your MacBook and copy the issued read-only access token.",
      "Store ONLY the Teller enrollment access token in Finances-Automation.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  fidelity: {
    id: "fidelity",
    displayName: "Fidelity",
    credentialClass: "class1_oauth_refresh",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-fidelity-oauth-refresh",
    fieldLabel: "refresh_token",
    loginUrl: "https://digital.fidelity.com/prgw/digital/login/full-page",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA login in your local MacBook browser.",
      "Provide ONLY the resulting OAuth refresh token bundle; never enter your Fidelity password or TOTP seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  robinhood: {
    id: "robinhood",
    displayName: "Robinhood",
    credentialClass: "class1_oauth_refresh",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-robinhood-oauth-refresh",
    fieldLabel: "refresh_token",
    loginUrl: "https://robinhood.com/login",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA login in your local MacBook browser.",
      "Provide ONLY the OAuth refresh token; never enter your Robinhood password or MFA seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  usaa: {
    id: "usaa",
    displayName: "USAA",
    credentialClass: "class1_oauth_refresh",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-usaa-oauth-refresh",
    fieldLabel: "refresh_token",
    loginUrl: "https://www.usaa.com/my/logon",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA login in your local MacBook browser.",
      "Provide ONLY the OAuth refresh token; never enter your USAA password, PIN, or TOTP seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  capone: {
    id: "capone",
    displayName: "Capital One",
    credentialClass: "class1_oauth_refresh",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-capone-oauth-refresh",
    fieldLabel: "refresh_token",
    loginUrl: "https://verified.capitalone.com/auth/signin",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA login in your local MacBook browser.",
      "Provide ONLY the OAuth refresh token; never enter your Capital One password or MFA seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  citi: {
    id: "citi",
    displayName: "Citi",
    credentialClass: "class1_oauth_refresh",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-citi-oauth-refresh",
    fieldLabel: "refresh_token",
    loginUrl: "https://online.citi.com/US/login.do",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA login in your local MacBook browser.",
      "Provide ONLY the OAuth refresh token; never enter your Citi password or MFA seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  costco: {
    id: "costco",
    displayName: "Costco",
    credentialClass: "class2_session_cookie",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-costco-session-bundle",
    fieldLabel: "session_bundle",
    loginUrl: "https://www.costco.com/LogonForm",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive sign-in on your personal MacBook browser.",
      "Provide ONLY the short-lived session cookie bundle; never enter your Costco password.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  nordstrom: {
    id: "nordstrom",
    displayName: "Nordstrom",
    credentialClass: "class2_session_cookie",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-nordstrom-session-bundle",
    fieldLabel: "session_bundle",
    loginUrl: "https://www.nordstromcard.com/login",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA sign-in on your personal MacBook browser.",
      "Provide ONLY the short-lived session cookie bundle; never enter your Nordstrom password.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  synchrony: {
    id: "synchrony",
    displayName: "Synchrony",
    credentialClass: "class2_session_cookie",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-synchrony-session-bundle",
    fieldLabel: "session_bundle",
    loginUrl: "https://www.mysynchrony.com/mysyf/home.html",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA sign-in on your personal MacBook browser.",
      "Provide ONLY the short-lived session cookie bundle; never enter your Synchrony password.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  audi: {
    id: "audi",
    displayName: "Audi Financial Services",
    credentialClass: "class2_session_cookie",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-audi-session-bundle",
    fieldLabel: "session_bundle",
    loginUrl: "https://www.audifs.com/",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA sign-in on your personal MacBook browser.",
      "Provide ONLY the short-lived session cookie bundle; never enter your Audi FS password.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
  edfinancial: {
    id: "edfinancial",
    displayName: "Edfinancial",
    credentialClass: "class2_session_cookie",
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: "finance-edfinancial-session-bundle",
    fieldLabel: "session_bundle",
    loginUrl: "https://edfinancial.studentaid.gov/",
    requiresLocalBrowser: true,
    instructions: [
      "Complete interactive MFA sign-in on your personal MacBook browser.",
      "Provide ONLY the short-lived session cookie bundle; never enter your FSA/Edfinancial password or TOTP seed.",
    ],
    forbiddenCredentials: FORBIDDEN_CREDENTIAL_SUMMARY,
  },
};

export function listFinanceProviders(): readonly FinanceProviderSpec[] {
  return Object.values(FINANCE_PROVIDERS);
}

export function getFinanceProvider(
  id: string | undefined,
): FinanceProviderSpec | undefined {
  if (id === undefined) return undefined;
  const parsed = FinanceProviderIdSchema.safeParse(id.trim().toLowerCase());
  if (!parsed.success) return undefined;
  return FINANCE_PROVIDERS[parsed.data];
}

export function isForbiddenCredentialKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (FORBIDDEN_FIELD_SET.has(normalized)) {
    return true;
  }
  return FORBIDDEN_KEY_PATTERN.test(normalized);
}

/**
 * Verifies that a provider spec obeys the Finances-Automation vault-isolation
 * invariant and does not declare a forbidden credential field.
 */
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

function assertSafeJsonPayload(trimmed: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return;
  }
  for (const key of Object.keys(parsed)) {
    if (isForbiddenCredentialKey(key)) {
      throw new Error(
        `Refusing credential payload: forbidden field '${key}' is not allowed in ${FINANCES_AUTOMATION_VAULT}.`,
      );
    }
  }
}

/**
 * Rejects credential payloads that appear to contain raw bank passwords,
 * TOTP/MFA seeds, or work Okta/SSO credentials.
 */
export function assertSafeCredentialPayload(rawPayload: string): void {
  const trimmed = rawPayload.trim();
  if (trimmed.length === 0) {
    throw new Error("Credential payload cannot be empty.");
  }
  if (/^otpauth:\/\//iu.test(trimmed)) {
    throw new Error(
      "Refusing credential payload: TOTP/MFA seeds (otpauth://) are forbidden.",
    );
  }
  if (/okta\.com|oktapreview\.com/iu.test(trimmed)) {
    throw new Error(
      "Refusing credential payload: work Okta/SSO credentials are forbidden.",
    );
  }
  if (trimmed.startsWith("{")) {
    assertSafeJsonPayload(trimmed);
  }
}

/**
 * Redacts explicit secret values and common bearer/cookie/key-value secret
 * patterns before any diagnostic string is printed.
 */
export function redactSecrets(
  text: string,
  secretValues: readonly string[] = [],
): string {
  let result = text;
  for (const secret of secretValues) {
    if (secret.length > 0) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  result = result.replaceAll(/(Bearer\s+)[^\s"']+/giu, "$1[REDACTED]");
  result = result.replaceAll(
    /((?:access_token|refresh_token|session_bundle|user_secret|access_url|password|cookie|authorization|token)\s*[:=]\s*)[^\s"',;]+/giu,
    "$1[REDACTED]",
  );
  return result;
}
