import { z } from "zod";
import { extractRegistrableDomain } from "./domain.ts";
import type { SyncItemInput } from "./types.ts";

/**
 * Layer 1 (NON-OVERRIDABLE): Core root-of-trust domains that MUST NEVER enter
 * iris-vault on either client (iris-vault-sync) or server (POST /api/sync).
 */
const CORE_BLOCKED_DOMAINS = [
  "1password.com",
  "1password.ca",
  "1password.eu",
  "1password.org",
  "1password.app",
  "1password.net",
  "1passwordservices.com",
  "onepassword.com",
  "agilebits.com",
  "tailscale.com",
  "appleid.apple.com",
  "icloud.com",
] as const;

/** Layer 2 (NON-OVERRIDABLE): Titles indicating 1Password / Emergency Kit. */
const CORE_BLOCKED_TITLE_RE =
  /\b(?:1password|1-password|1\s+password|one\s+password|onepassword|1p|agilebits|emergency\s+kit)\b/iu;

/** Layer 3 (NON-OVERRIDABLE): Field IDs/labels for 1Password Secret/Master keys. */
const CORE_BLOCKED_FIELD_LABEL_RE =
  /secret[\s_-]?key|account[\s_-]?key|emergency[\s_-]?kit|master[\s_-]?password/iu;

/** Layer 4 (NON-OVERRIDABLE): 1Password Secret Key token detector (A3 + 32 alnum). */
const SECRET_KEY_EXACT_RE = /^A3[A-Z0-9]{32}$/u;
const SECRET_KEY_EMBEDDED_RE = /(?:^|[^A-Z0-9])A3[A-Z0-9]{32}(?:$|[^A-Z0-9])/u;

export const OpFieldSchema = z.looseObject({
  id: z.string().optional(),
  label: z.string().optional(),
  type: z.string().optional(),
  purpose: z.string().optional(),
  value: z.unknown().optional(),
  totp: z.string().optional(),
  section: z.looseObject({ id: z.string().optional() }).nullish(),
});
export type OpField = z.infer<typeof OpFieldSchema>;

const OpUrlSchema = z.looseObject({
  href: z.string().optional(),
  primary: z.boolean().optional(),
});

export const OpRawItemSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().default("Untitled"),
  category: z.string().default(""),
  tags: z.array(z.string()).nullish(),
  updated_at: z.string().nullish(),
  urls: z.array(OpUrlSchema).nullish(),
  fields: z.array(OpFieldSchema).nullish(),
});
export type OpRawItem = z.infer<typeof OpRawItemSchema>;

export function matchesDomainList(
  raw: string,
  list: readonly string[],
): boolean {
  const lower = raw.trim().toLowerCase();
  if (lower.length === 0) return false;
  let host = lower;
  try {
    host = lower.includes("://")
      ? new URL(lower).hostname.toLowerCase()
      : new URL(`https://${lower}`).hostname.toLowerCase();
  } catch {
    host = lower;
  }
  const reg = extractRegistrableDomain(host);
  return list.some(
    (blocked) =>
      host === blocked || host.endsWith(`.${blocked}`) || reg === blocked,
  );
}

export function containsSecretKeyPattern(text: string): boolean {
  if (text.length < 34) return false;
  const upper = text.toUpperCase();
  // Check whitespace-separated tokens after stripping hyphens (handles both
  // "backup key a3112233..." and "Secret Key: A3-XXXXXX-XXXXXX-...")
  const tokens = upper.split(/\s+/u);
  for (const tok of tokens) {
    const compact = tok.replaceAll("-", "");
    if (SECRET_KEY_EMBEDDED_RE.test(compact)) return true;
  }
  // Also catch space-separated 7-group keys ("A3 XXXXXX XXXXXX XXXXX ...")
  for (let i = 0; i + 6 < tokens.length; i += 1) {
    const joined = tokens
      .slice(i, i + 7)
      .join("")
      .replaceAll("-", "");
    if (SECRET_KEY_EXACT_RE.test(joined)) return true;
  }
  return false;
}

function collectRawStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRawStrings(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) collectRawStrings(v, out);
  }
}

export function checkCoreBlocklistRaw(item: OpRawItem): string | null {
  if (CORE_BLOCKED_TITLE_RE.test(item.title)) {
    return "core_blocklist:title";
  }
  for (const u of item.urls ?? []) {
    if (
      u.href !== undefined &&
      matchesDomainList(u.href, CORE_BLOCKED_DOMAINS)
    ) {
      return "core_blocklist:domain";
    }
  }
  for (const field of item.fields ?? []) {
    const labelText = `${field.id ?? ""} ${field.label ?? ""}`;
    if (CORE_BLOCKED_FIELD_LABEL_RE.test(labelText)) {
      return "core_blocklist:field_label";
    }
  }
  const allStrings: string[] = [];
  collectRawStrings(item, allStrings);
  if (allStrings.some((s) => containsSecretKeyPattern(s))) {
    return "core_blocklist:secret_key_pattern";
  }
  return null;
}

/**
 * Server-side non-overridable enforcement called on every `SyncItemInput`
 * received by `POST /api/sync`.
 */
export function checkCoreBlocklistSyncedItem(
  item: SyncItemInput,
): string | null {
  if (CORE_BLOCKED_TITLE_RE.test(item.title)) return "core_blocklist:title";
  if (item.domains.some((d) => matchesDomainList(d, CORE_BLOCKED_DOMAINS))) {
    return "core_blocklist:domain";
  }
  if (
    item.payload.kind === "login" &&
    item.payload.urls.some((u) => matchesDomainList(u, CORE_BLOCKED_DOMAINS))
  ) {
    return "core_blocklist:url";
  }
  const allStrings: string[] = [];
  collectRawStrings(item.payload, allStrings);
  if (allStrings.some((s) => containsSecretKeyPattern(s))) {
    return "core_blocklist:secret_key_pattern";
  }
  return null;
}
