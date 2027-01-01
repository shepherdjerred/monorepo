import path from "node:path";
import { z } from "zod";

export const VaultItemKindSchema = z.enum(["login", "card", "identity"]);
export type VaultItemKind = z.infer<typeof VaultItemKindSchema>;

export const VaultItemPolicySchema = z.enum(["ask", "deny"]);
export type VaultItemPolicy = z.infer<typeof VaultItemPolicySchema>;

export const VaultSecretSlotSchema = z.enum([
  "username",
  "password",
  "totp",
  "cardholder",
  "number",
  "cvv",
  "expiry_month",
  "expiry_year_2",
  "expiry_year_4",
  "expiry_mmyy",
  "expiry_mmyyyy",
  "zip",
  "first_name",
  "last_name",
  "full_name",
  "email",
  "phone",
  "address_line1",
  "address_line2",
  "city",
  "state",
  "country",
]);
export type VaultSecretSlot = z.infer<typeof VaultSecretSlotSchema>;

export const LoginPayloadSchema = z.object({
  kind: z.literal("login"),
  username: z.string(),
  password: z.string(),
  totpUri: z.string().optional(),
  urls: z.array(z.string()),
});
export type LoginPayload = z.infer<typeof LoginPayloadSchema>;

export const CardPayloadSchema = z.object({
  kind: z.literal("card"),
  cardholder: z.string(),
  number: z.string(),
  cvv: z.string(),
  expMonth: z.string(),
  expYear: z.string(),
  brand: z.string().optional(),
  zip: z.string().optional(),
});
export type CardPayload = z.infer<typeof CardPayloadSchema>;

export const IdentityPayloadSchema = z.object({
  kind: z.literal("identity"),
  firstName: z.string(),
  lastName: z.string(),
  fullName: z.string(),
  email: z.string(),
  phone: z.string(),
  addressLine1: z.string(),
  addressLine2: z.string(),
  city: z.string(),
  state: z.string(),
  zip: z.string(),
  country: z.string(),
});
export type IdentityPayload = z.infer<typeof IdentityPayloadSchema>;

export const VaultPayloadSchema = z.discriminatedUnion("kind", [
  LoginPayloadSchema,
  CardPayloadSchema,
  IdentityPayloadSchema,
]);
export type VaultPayload = z.infer<typeof VaultPayloadSchema>;

export const SyncItemInputSchema = z.object({
  id: z.string().min(1).max(160),
  kind: VaultItemKindSchema,
  title: z.string().min(1).max(240),
  domains: z.array(z.string().min(1).max(255)),
  hint: z.string().max(160),
  tags: z.array(z.string().max(80)).default([]),
  opUpdatedAt: z.string().max(80).default(""),
  payload: VaultPayloadSchema,
});
export type SyncItemInput = z.infer<typeof SyncItemInputSchema>;

export const SyncPayloadSchema = z.object({
  items: z.array(SyncItemInputSchema),
  forcePrune: z.boolean().default(false),
});

export const VaultRequestInputSchema = z.object({
  sessionId: z.string().min(1).max(160),
  chatSessionId: z.string().min(1).max(160).optional(),
  tabId: z.string().min(1).max(160),
  kind: VaultItemKindSchema,
  includeIdentity: z.boolean().default(false),
  topUrl: z.string().min(1).max(2048),
  reason: z.string().min(1).max(500),
});
export type VaultRequestInput = z.infer<typeof VaultRequestInputSchema>;

export type VaultItemSummary = {
  readonly id: string;
  readonly kind: VaultItemKind;
  readonly title: string;
  readonly domains: readonly string[];
  readonly hint: string;
  readonly policy: VaultItemPolicy;
  readonly hasTotp: boolean;
  readonly syncedAt: string;
};

export type StoredPasskey = {
  readonly id: string;
  readonly label: string;
  readonly publicKeyB64: string;
  readonly counter: number;
  readonly transports: readonly string[];
  readonly deviceType: string;
  readonly backedUp: boolean;
  readonly aaguid: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
};

export type VaultApprovalRequest = {
  readonly id: string;
  readonly sessionId: string;
  readonly chatSessionId: string | null;
  readonly tabId: string;
  readonly kind: VaultItemKind;
  readonly includeIdentity: boolean;
  readonly topUrl: string;
  readonly domain: string;
  readonly reason: string;
  readonly status: "pending" | "approved" | "denied" | "expired";
  readonly leaseId: string | null;
  readonly fields: readonly VaultSecretSlot[];
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly resolvedAt: string | null;
};

export type VaultLease = {
  readonly id: string;
  readonly requestId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly kind: VaultItemKind;
  readonly itemId: string;
  readonly identityItemId: string | null;
  readonly domain: string;
  readonly fields: readonly VaultSecretSlot[];
  readonly fieldCounts: Readonly<Record<string, number>>;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
};

export type DomainGrant = {
  readonly id: string;
  readonly domain: string;
  readonly itemId: string;
  readonly title: string;
  readonly hint: string;
  readonly scope: "chat" | "global";
  readonly chatSessionId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
};

export type SyncTokenRecord = {
  readonly id: string;
  readonly label: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
};

export type VaultAuditEntry = {
  readonly id: number;
  readonly timestamp: string;
  readonly action: string;
  readonly domain: string | null;
  readonly itemId: string | null;
  readonly field: string | null;
  readonly detail: string;
};

export type VaultPaths = {
  readonly stateDir: string;
  readonly runDir: string;
  readonly dbPath: string;
  readonly masterKeyPath: string;
  readonly browserTokenPath: string;
  readonly brokerTokenPath: string;
  readonly bootstrapTokenPath: string;
  readonly webSocketPath: string;
  readonly requestSocketPath: string;
  readonly fillSocketPath: string;
  /** The guard's way in. Only its own user can open it. */
  readonly guardSocketPath: string;
  readonly guardStateDir: string;
};

export function defaultVaultPaths(
  stateDir = Bun.env["IRIS_VAULT_STATE_DIR"] ?? "/var/lib/iris-vault",
  runDir = Bun.env["IRIS_VAULT_RUN_DIR"] ?? "/private/var/run/iris-vault",
): VaultPaths {
  return {
    stateDir,
    runDir,
    dbPath: path.join(stateDir, "vault.sqlite"),
    masterKeyPath: path.join(stateDir, "master.key"),
    browserTokenPath: path.join(stateDir, "browser-fill.token"),
    brokerTokenPath: path.join(stateDir, "broker.token"),
    bootstrapTokenPath: path.join(stateDir, "bootstrap.token"),
    webSocketPath: path.join(runDir, "web.sock"),
    requestSocketPath: path.join(runDir, "request.sock"),
    fillSocketPath: path.join(runDir, "fill.sock"),
    guardSocketPath: path.join(runDir, "guard.sock"),
    guardStateDir: "/private/var/lib/iris-guard",
  };
}
