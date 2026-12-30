import { z } from "zod";
import {
  extractRegistrableDomain,
  maskCardHint,
  maskUsername,
  parseOpExpiry,
} from "./domain.ts";
import {
  checkCoreBlocklistRaw,
  matchesDomainList,
  type OpField,
  type OpRawItem,
} from "./op-blocklist.ts";
import type {
  CardPayload,
  IdentityPayload,
  LoginPayload,
  SyncItemInput,
} from "./types.ts";

/** Configurable high-risk defaults (overrideable via ~/.config/iris-vault/sync.json). */
export const DEFAULT_DENY_DOMAINS: readonly string[] = [
  "chase.com",
  "bankofamerica.com",
  "wellsfargo.com",
  "citi.com",
  "capitalone.com",
  "discover.com",
  "americanexpress.com",
  "fidelity.com",
  "vanguard.com",
  "schwab.com",
  "robinhood.com",
  "coinbase.com",
  "kraken.com",
  "irs.gov",
  "ssa.gov",
  "login.gov",
  "id.me",
];

export const DEFAULT_DENY_TAGS: readonly string[] = ["no-iris", "iris-deny"];

export type SyncFilterConfig = {
  readonly denyDomains?: readonly string[];
  readonly allowDomains?: readonly string[];
  readonly denyTags?: readonly string[];
};

const StructuredAddressSchema = z.looseObject({
  street: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  country: z.string().optional(),
});

function fieldStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Brace-depth streaming parser for `op item get - --reveal --format json`,
 * which emits concatenated multi-line JSON objects (`{...}\n{...}\n`).
 */
export function parseConcatenatedJsonObjects(raw: string): unknown[] {
  const results: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? "";
    if (inString) {
      const wasEscaped: boolean = escaped;
      escaped = !wasEscaped && ch === "\\";
      inString = wasEscaped || ch !== '"';
      continue;
    }
    switch (ch) {
      case '"':
        inString = true;
        break;
      case "{":
        if (depth === 0) start = i;
        depth += 1;
        break;
      case "}":
        depth -= 1;
        if (depth === 0 && start !== -1) {
          results.push(JSON.parse(raw.slice(start, i + 1)));
          start = -1;
        }
        break;
      default:
        break;
    }
  }
  if (depth !== 0) throw new Error("Truncated JSON object in op CLI output");
  return results;
}

function isNotesField(f: OpField): boolean {
  return f.id === "notesPlain" || f.purpose === "NOTES";
}

function collectLoginDomains(urls: readonly string[]): string[] {
  const domainSet = new Set<string>();
  for (const u of urls) {
    const d = extractRegistrableDomain(u);
    if (d !== null) domainSet.add(d);
  }
  return [...domainSet];
}

function extractLoginPayload(item: OpRawItem): {
  readonly payload: LoginPayload;
  readonly domains: string[];
  readonly hint: string;
} | null {
  let username = "";
  let password = "";
  let totpUri: string | undefined;
  for (const f of item.fields ?? []) {
    if (isNotesField(f)) continue;
    const val = fieldStr(f.value);
    if (f.purpose === "USERNAME" || f.id === "username") username = val;
    else if (f.purpose === "PASSWORD" || f.id === "password") password = val;
    else if (f.type === "OTP" && val.length > 0) totpUri = val;
  }
  if (username.length === 0 && password.length === 0) return null;
  const urls = (item.urls ?? [])
    .map((u) => fieldStr(u.href))
    .filter((u) => u.length > 0);
  return {
    payload: {
      kind: "login",
      username,
      password,
      ...(totpUri === undefined ? {} : { totpUri }),
      urls,
    },
    domains: collectLoginDomains(urls),
    hint: maskUsername(username),
  };
}

function assignCardField(f: OpField, fields: Record<string, string>): void {
  if (isNotesField(f)) return;
  const val = fieldStr(f.value);
  if (f.id === "cardholder") fields["cardholder"] = val;
  else if (f.id === "ccnum") {
    fields["number"] = val.replaceAll(/[\s-]+/gu, "");
  } else if (f.id === "cvv") fields["cvv"] = val;
  else if (f.id === "expiry") fields["exp"] = val;
  else if (
    f.type === "MONTH_YEAR" &&
    f.id !== "validFrom" &&
    fields["exp"] === undefined
  ) {
    fields["exp"] = val;
  } else if (f.id === "type" || f.type === "CREDIT_CARD_TYPE") {
    fields["brand"] = val;
  }
}

function extractCardPayload(item: OpRawItem): {
  readonly payload: CardPayload;
  readonly hint: string;
} | null {
  const fields: Record<string, string> = {};
  for (const f of item.fields ?? []) assignCardField(f, fields);
  const number = fields["number"] ?? "";
  if (number.length < 12) return null;
  const { expMonth, expYear } = parseOpExpiry(fields["exp"] ?? "");
  const brand = fields["brand"] ?? "";
  return {
    payload: {
      kind: "card",
      cardholder: fields["cardholder"] ?? "",
      number,
      cvv: fields["cvv"] ?? "",
      expMonth,
      expYear,
      ...(brand.length > 0 ? { brand } : {}),
    },
    hint: maskCardHint(brand, number),
  };
}

type MutableIdentity = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
};

const ADDRESS_FIELD_MAP: Readonly<Record<string, keyof MutableIdentity>> = {
  street: "addressLine1",
  address: "addressLine1",
  address1: "addressLine1",
  address2: "addressLine2",
  city: "city",
  state: "state",
  province: "state",
  zip: "zip",
  postalcode: "zip",
  country: "country",
};

function applyAddressObject(value: object, out: MutableIdentity): void {
  const rec = StructuredAddressSchema.safeParse(value);
  if (!rec.success) return;
  const d = rec.data;
  if (d.street !== undefined) out.addressLine1 = d.street.trim();
  if (d.city !== undefined) out.city = d.city.trim();
  if (d.state !== undefined) out.state = d.state.trim();
  if (d.zip !== undefined) out.zip = d.zip.trim();
  if (d.country !== undefined) out.country = d.country.trim();
}

function applyAddressField(
  id: string,
  value: unknown,
  out: MutableIdentity,
): void {
  if (value !== null && typeof value === "object") {
    applyAddressObject(value, out);
    return;
  }
  const lower = id.toLowerCase();
  const key =
    ADDRESS_FIELD_MAP[lower] ??
    (lower.includes("street") ? "addressLine1" : undefined);
  if (key !== undefined) out[key] = fieldStr(value);
}

const PHONE_IDS = new Set(["defphone", "cellphone", "homephone"]);

function applyIdentityField(f: OpField, out: MutableIdentity): void {
  // Strictly strip notesPlain, identification section (SSN/passport/DL/DOB), and CONCEALED fields.
  if (
    isNotesField(f) ||
    f.type === "CONCEALED" ||
    f.section?.id === "identification"
  ) {
    return;
  }
  const id = f.id ?? "";
  if (f.section?.id === "address" || f.type === "ADDRESS") {
    applyAddressField(id, f.value, out);
    return;
  }
  const val = fieldStr(f.value);
  if (id === "firstname") out.firstName = val;
  else if (id === "lastname") out.lastName = val;
  else if (id === "email") out.email = val;
  else if (out.phone.length === 0 && PHONE_IDS.has(id)) out.phone = val;
}

function extractIdentityPayload(item: OpRawItem): {
  readonly payload: IdentityPayload;
  readonly hint: string;
} | null {
  const out: MutableIdentity = {
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    zip: "",
    country: "",
  };
  for (const f of item.fields ?? []) applyIdentityField(f, out);
  const fullName = `${out.firstName} ${out.lastName}`.trim();
  const hasAny =
    fullName.length > 0 || out.email.length > 0 || out.addressLine1.length > 0;
  if (!hasAny) return null;
  const parts = [fullName, out.city, out.state].filter((p) => p.length > 0);
  return {
    payload: { kind: "identity", fullName, ...out },
    hint: parts.length > 0 ? parts.join(" · ") : item.title,
  };
}

export type TransformOpResult =
  | { readonly status: "include"; readonly item: SyncItemInput }
  | { readonly status: "exclude"; readonly reason: string };

function sanitizeTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  return (trimmed.length > 0 ? trimmed : "Untitled").slice(0, 240);
}

function sanitizeTags(tags: readonly string[]): string[] {
  return tags.map((t) => t.slice(0, 80));
}

function transformLoginItem(
  raw: OpRawItem,
  tags: string[],
  config: SyncFilterConfig,
): TransformOpResult {
  const login = extractLoginPayload(raw);
  if (login === null) return { status: "exclude", reason: "empty_login" };
  const allow = new Set(
    (config.allowDomains ?? []).map((d) => d.toLowerCase()),
  );
  const deny = (config.denyDomains ?? DEFAULT_DENY_DOMAINS).filter(
    (d) => !allow.has(d.toLowerCase()),
  );
  if (login.domains.some((d) => matchesDomainList(d, deny))) {
    return { status: "exclude", reason: "denied_domain" };
  }
  return {
    status: "include",
    item: {
      id: raw.id,
      kind: "login",
      title: sanitizeTitle(raw.title),
      domains: login.domains,
      hint: login.hint.slice(0, 160),
      tags: sanitizeTags(tags),
      opUpdatedAt: (raw.updated_at ?? "").slice(0, 80),
      payload: login.payload,
    },
  };
}

export function transformOpItem(
  raw: OpRawItem,
  config: SyncFilterConfig = {},
): TransformOpResult {
  const coreBlocked = checkCoreBlocklistRaw(raw);
  if (coreBlocked !== null) return { status: "exclude", reason: coreBlocked };

  const denyTags = new Set(
    (config.denyTags ?? DEFAULT_DENY_TAGS).map((t) => t.toLowerCase()),
  );
  const tags = raw.tags ?? [];
  if (tags.some((t) => denyTags.has(t.toLowerCase()))) {
    return { status: "exclude", reason: "denied_tag" };
  }

  const cat = raw.category.toUpperCase();
  if (cat === "LOGIN") return transformLoginItem(raw, tags, config);
  if (cat === "CREDIT_CARD") {
    const card = extractCardPayload(raw);
    if (card === null) return { status: "exclude", reason: "empty_card" };
    return {
      status: "include",
      item: {
        id: raw.id,
        kind: "card",
        title: sanitizeTitle(raw.title),
        domains: [],
        hint: card.hint.slice(0, 160),
        tags: sanitizeTags(tags),
        opUpdatedAt: (raw.updated_at ?? "").slice(0, 80),
        payload: card.payload,
      },
    };
  }
  if (cat === "IDENTITY") {
    const id = extractIdentityPayload(raw);
    if (id === null) return { status: "exclude", reason: "empty_identity" };
    return {
      status: "include",
      item: {
        id: raw.id,
        kind: "identity",
        title: sanitizeTitle(raw.title),
        domains: [],
        hint: id.hint.slice(0, 160),
        tags: sanitizeTags(tags),
        opUpdatedAt: (raw.updated_at ?? "").slice(0, 80),
        payload: id.payload,
      },
    };
  }
  return { status: "exclude", reason: `unsupported_category:${cat}` };
}
