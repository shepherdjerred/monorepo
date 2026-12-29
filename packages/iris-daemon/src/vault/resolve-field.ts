import type { ResolveVaultFieldRequest } from "@shepherdjerred/browser/secret-fill-contract";
import {
  areEquivalentDomains,
  extractRegistrableDomain,
  isAllowedCardFrame,
  isAllowedTransportUrl,
} from "./domain.ts";
import { type VaultStore, VaultStoreError } from "./store.ts";
import { generateTotp } from "./totp.ts";
import type {
  CardPayload,
  IdentityPayload,
  LoginPayload,
  VaultLease,
  VaultSecretSlot,
} from "./types.ts";

const SENSITIVE_SLOTS = new Set<VaultSecretSlot>([
  "password",
  "totp",
  "number",
  "cvv",
]);

const CARD_SLOTS = new Set<VaultSecretSlot>([
  "cardholder",
  "number",
  "cvv",
  "expiry_month",
  "expiry_year_2",
  "expiry_year_4",
  "expiry_mmyy",
  "expiry_mmyyyy",
  "zip",
]);

const IDENTITY_SLOT_KEYS: readonly (readonly [
  keyof IdentityPayload,
  VaultSecretSlot,
])[] = [
  ["firstName", "first_name"],
  ["lastName", "last_name"],
  ["fullName", "full_name"],
  ["email", "email"],
  ["phone", "phone"],
  ["addressLine1", "address_line1"],
  ["addressLine2", "address_line2"],
  ["city", "city"],
  ["state", "state"],
  ["zip", "zip"],
  ["country", "country"],
];

const MAX_CARD_FILLS_PER_FIELD = 2;

function addCardSlots(card: CardPayload, slots: Set<VaultSecretSlot>): void {
  if (card.cardholder.length > 0) slots.add("cardholder");
  if (card.number.length > 0) slots.add("number");
  if (card.cvv.length > 0) slots.add("cvv");
  if (card.expMonth.length > 0) slots.add("expiry_month");
  if (card.expYear.length >= 2) {
    slots.add("expiry_year_2");
    slots.add("expiry_year_4");
    if (card.expMonth.length > 0) {
      slots.add("expiry_mmyy");
      slots.add("expiry_mmyyyy");
    }
  }
  if ((card.zip ?? "").length > 0) slots.add("zip");
}

function addIdentitySlots(
  id: IdentityPayload,
  slots: Set<VaultSecretSlot>,
): void {
  for (const [prop, slot] of IDENTITY_SLOT_KEYS) {
    const val = id[prop];
    if (typeof val === "string" && val.length > 0) slots.add(slot);
  }
}

export function slotsForApprovedItems(
  primary: LoginPayload | CardPayload | IdentityPayload,
  identity?: IdentityPayload | null,
): VaultSecretSlot[] {
  const slots = new Set<VaultSecretSlot>();
  switch (primary.kind) {
    case "login":
      if (primary.username.length > 0) slots.add("username");
      if (primary.password.length > 0) slots.add("password");
      if ((primary.totpUri ?? "").length > 0) slots.add("totp");
      break;
    case "card":
      addCardSlots(primary, slots);
      break;
    case "identity":
      addIdentitySlots(primary, slots);
      break;
  }
  if (identity !== undefined && identity !== null) {
    addIdentitySlots(identity, slots);
  }
  return [...slots];
}

function assertLeaseTimingAndScope(
  lease: VaultLease,
  input: ResolveVaultFieldRequest,
): void {
  if (lease.revokedAt !== null) {
    throw new VaultStoreError(403, "Lease has been revoked");
  }
  if (lease.expiresAt <= new Date().toISOString()) {
    throw new VaultStoreError(403, "Lease has expired");
  }
  if (lease.tabId !== input.tabId || lease.sessionId !== input.sessionId) {
    throw new VaultStoreError(
      403,
      "Lease is locked to a different browser tab or session",
    );
  }
  if (!lease.fields.includes(input.field)) {
    throw new VaultStoreError(
      403,
      `Field "${input.field}" is not authorized by this lease`,
    );
  }
  if (
    lease.kind === "card" &&
    CARD_SLOTS.has(input.field) &&
    (lease.fieldCounts[input.field] ?? 0) >= MAX_CARD_FILLS_PER_FIELD
  ) {
    throw new VaultStoreError(
      403,
      `Card field "${input.field}" exceeded max ${String(MAX_CARD_FILLS_PER_FIELD)} fills for this lease`,
    );
  }
}

function assertLeaseOriginSafe(
  lease: VaultLease,
  input: ResolveVaultFieldRequest,
  allowInsecureLocalhost: boolean,
): void {
  if (
    !isAllowedTransportUrl(input.currentTopUrl, allowInsecureLocalhost) ||
    !isAllowedTransportUrl(input.currentFrameUrl, allowInsecureLocalhost)
  ) {
    throw new VaultStoreError(403, "Secret fill requires HTTPS URLs");
  }
  const topDomain = extractRegistrableDomain(input.currentTopUrl);
  if (topDomain === null || !areEquivalentDomains(topDomain, lease.domain)) {
    throw new VaultStoreError(
      403,
      `Lease is locked to "${lease.domain}", refusing "${topDomain ?? "unknown"}"`,
    );
  }
  if (lease.kind === "card") {
    if (
      !isAllowedCardFrame(
        input.currentTopUrl,
        input.currentFrameUrl,
        allowInsecureLocalhost,
      )
    ) {
      throw new VaultStoreError(
        403,
        "Card fill refused: iframe origin is not same-site or an allowlisted payment processor",
      );
    }
    return;
  }
  const frameDomain = extractRegistrableDomain(input.currentFrameUrl);
  if (
    frameDomain === null ||
    !areEquivalentDomains(frameDomain, lease.domain)
  ) {
    throw new VaultStoreError(
      403,
      "Login/identity fill refused: cross-site iframe does not match approved domain",
    );
  }
}

function assertElementMetaSafe(input: ResolveVaultFieldRequest): void {
  const { elementMeta, field } = input;
  if (elementMeta.inputType === "search") {
    throw new VaultStoreError(400, "Refusing to fill search input");
  }
  if (elementMeta.formMethod === "get") {
    throw new VaultStoreError(400, "Refusing to fill GET form");
  }
  if (field === "password" && elementMeta.inputType !== "password") {
    throw new VaultStoreError(
      400,
      'Password field requires an <input type="password"> target',
    );
  }
}

function readIdentitySlot(
  id: IdentityPayload,
  field: VaultSecretSlot,
): string | null {
  const entry = IDENTITY_SLOT_KEYS.find(([, slot]) => slot === field);
  if (entry === undefined) return null;
  const val = id[entry[0]];
  return typeof val === "string" && val.length > 0 ? val : null;
}

function readCardSlot(
  card: CardPayload,
  field: VaultSecretSlot,
  identity: IdentityPayload | null,
): string | null {
  const year4 = card.expYear.length === 2 ? `20${card.expYear}` : card.expYear;
  const year2 = card.expYear.slice(-2);
  const map: Partial<Record<VaultSecretSlot, string>> = {
    cardholder: card.cardholder,
    number: card.number,
    cvv: card.cvv,
    expiry_month: card.expMonth,
    expiry_year_2: year2,
    expiry_year_4: year4,
    expiry_mmyy: `${card.expMonth}/${year2}`,
    expiry_mmyyyy: `${card.expMonth}/${year4}`,
    zip: (card.zip ?? "").length > 0 ? (card.zip ?? "") : (identity?.zip ?? ""),
  };
  const direct = map[field];
  if (direct !== undefined && direct.length > 0) return direct;
  return identity === null ? null : readIdentitySlot(identity, field);
}

function readLoginSlot(
  login: LoginPayload,
  field: VaultSecretSlot,
): string | null {
  if (field === "username") return login.username;
  if (field === "password") return login.password;
  if (field === "totp" && login.totpUri !== undefined) {
    return generateTotp(login.totpUri).code;
  }
  return null;
}

export function resolveLeaseField(params: {
  readonly store: VaultStore;
  readonly input: ResolveVaultFieldRequest;
  readonly allowInsecureLocalhost?: boolean | undefined;
}): { readonly value: string; readonly sensitive: boolean } {
  const { store, input } = params;
  const lease = store.getLease(input.leaseId);
  if (lease === null) throw new VaultStoreError(404, "Lease not found");

  assertLeaseTimingAndScope(lease, input);
  assertLeaseOriginSafe(lease, input, params.allowInsecureLocalhost === true);
  assertElementMetaSafe(input);

  const primary = store.getDecryptedItem(lease.itemId);
  if (primary === null || primary.summary.policy === "deny") {
    throw new VaultStoreError(403, "Vault item is unavailable or denied");
  }
  const identityRecord =
    lease.identityItemId === null
      ? null
      : store.getDecryptedItem(lease.identityItemId);
  const identityPayload =
    identityRecord?.payload.kind === "identity" ? identityRecord.payload : null;

  let value: string | null = null;
  switch (primary.payload.kind) {
    case "login":
      value = readLoginSlot(primary.payload, input.field);
      break;
    case "card":
      value = readCardSlot(primary.payload, input.field, identityPayload);
      break;
    case "identity":
      value = readIdentitySlot(primary.payload, input.field);
      break;
  }

  if (value === null || value.length === 0) {
    throw new VaultStoreError(
      404,
      `Field "${input.field}" is not populated on approved item`,
    );
  }

  store.incrementLeaseFieldCount(lease.id, input.field);
  store.appendAudit({
    action: "field_resolved",
    domain: lease.domain,
    itemId: lease.itemId,
    field: input.field,
    detail: `lease=${lease.id}`,
  });
  return { value, sensitive: SENSITIVE_SLOTS.has(input.field) };
}
