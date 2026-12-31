import { z } from "zod";
import {
  type DomainGrant,
  type StoredPasskey,
  type SyncTokenRecord,
  type VaultApprovalRequest,
  type VaultAuditEntry,
  VaultItemKindSchema,
  VaultItemPolicySchema,
  type VaultItemSummary,
  type VaultLease,
  VaultSecretSlotSchema,
} from "./types.ts";

export const VAULT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  domains_json TEXT NOT NULL,
  hint TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  has_totp INTEGER NOT NULL DEFAULT 0,
  policy TEXT NOT NULL DEFAULT 'ask',
  encrypted_payload TEXT NOT NULL,
  op_updated_at TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  credential_public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]',
  device_type TEXT NOT NULL DEFAULT 'multiDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  aaguid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL,
  request_id TEXT,
  payload_hash TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  chat_session_id TEXT,
  tab_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  include_identity INTEGER NOT NULL DEFAULT 0,
  top_url TEXT NOT NULL,
  top_origin TEXT NOT NULL,
  domain TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  lease_id TEXT,
  fields_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS leases (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tab_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  identity_item_id TEXT,
  domain TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  field_counts_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS domain_grants (
  id TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  item_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(domain, item_id)
);

CREATE TABLE IF NOT EXISTS chat_login_grants (
  id TEXT PRIMARY KEY,
  chat_session_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  item_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(chat_session_id, domain, item_id)
);

CREATE TABLE IF NOT EXISTS permission_tasks (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  items_json TEXT NOT NULL,
  status TEXT NOT NULL,
  duration TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  chat_id TEXT,
  fingerprint TEXT,
  item_id TEXT,
  identity_item_id TEXT,
  single_use INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS bootstrap_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS operator_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  action TEXT NOT NULL,
  domain TEXT,
  item_id TEXT,
  field TEXT,
  detail TEXT NOT NULL
);
`;

const StringArraySchema = z.array(z.string());
const SlotArraySchema = z.array(VaultSecretSlotSchema);
const FieldCountsSchema = z.record(z.string(), z.number().int().nonnegative());

export const ItemRowSchema = z.object({
  id: z.string(),
  kind: VaultItemKindSchema,
  title: z.string(),
  domains_json: z.string(),
  hint: z.string(),
  policy: VaultItemPolicySchema,
  has_totp: z.number(),
  encrypted_payload: z.string(),
  synced_at: z.string(),
});

export function toItemSummary(
  row: z.infer<typeof ItemRowSchema>,
): VaultItemSummary {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    domains: StringArraySchema.parse(JSON.parse(row.domains_json)),
    hint: row.hint,
    policy: row.policy,
    hasTotp: row.has_totp === 1,
    syncedAt: row.synced_at,
  };
}

export const PasskeyRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  credential_public_key: z.string(),
  counter: z.number(),
  transports_json: z.string(),
  device_type: z.string(),
  backed_up: z.number(),
  aaguid: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
});

export function toStoredPasskey(
  row: z.infer<typeof PasskeyRowSchema>,
): StoredPasskey {
  return {
    id: row.id,
    label: row.label,
    publicKeyB64: row.credential_public_key,
    counter: row.counter,
    transports: StringArraySchema.parse(JSON.parse(row.transports_json)),
    deviceType: row.device_type,
    backedUp: row.backed_up === 1,
    aaguid: row.aaguid,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

export const RequestRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  chat_session_id: z.string().nullable().optional(),
  tab_id: z.string(),
  kind: VaultItemKindSchema,
  include_identity: z.number(),
  top_url: z.string(),
  domain: z.string(),
  reason: z.string(),
  status: z.enum(["pending", "approved", "denied", "expired"]),
  lease_id: z.string().nullable(),
  fields_json: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  resolved_at: z.string().nullable(),
});

export function toApprovalRequest(
  row: z.infer<typeof RequestRowSchema>,
): VaultApprovalRequest {
  return {
    id: row.id,
    sessionId: row.session_id,
    chatSessionId: row.chat_session_id ?? null,
    tabId: row.tab_id,
    kind: row.kind,
    includeIdentity: row.include_identity === 1,
    topUrl: row.top_url,
    domain: row.domain,
    reason: row.reason,
    status: row.status,
    leaseId: row.lease_id,
    fields: SlotArraySchema.parse(JSON.parse(row.fields_json)),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    resolvedAt: row.resolved_at,
  };
}

export const LeaseRowSchema = z.object({
  id: z.string(),
  request_id: z.string(),
  session_id: z.string(),
  tab_id: z.string(),
  kind: VaultItemKindSchema,
  item_id: z.string(),
  identity_item_id: z.string().nullable(),
  domain: z.string(),
  fields_json: z.string(),
  field_counts_json: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  revoked_at: z.string().nullable(),
});

export function toVaultLease(row: z.infer<typeof LeaseRowSchema>): VaultLease {
  return {
    id: row.id,
    requestId: row.request_id,
    sessionId: row.session_id,
    tabId: row.tab_id,
    kind: row.kind,
    itemId: row.item_id,
    identityItemId: row.identity_item_id,
    domain: row.domain,
    fields: SlotArraySchema.parse(JSON.parse(row.fields_json)),
    fieldCounts: FieldCountsSchema.parse(JSON.parse(row.field_counts_json)),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

export const GrantRowSchema = z.object({
  id: z.string(),
  domain: z.string(),
  item_id: z.string(),
  title: z.string(),
  hint: z.string(),
  chat_session_id: z.string().nullable().optional(),
  created_at: z.string(),
  expires_at: z.string(),
});

export function toDomainGrant(
  row: z.infer<typeof GrantRowSchema>,
): DomainGrant {
  const chatSessionId = row.chat_session_id ?? null;
  return {
    id: row.id,
    domain: row.domain,
    itemId: row.item_id,
    title: row.title,
    hint: row.hint,
    scope: chatSessionId === null ? "global" : "chat",
    chatSessionId,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export const SyncTokenRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
});

export function toSyncToken(
  row: z.infer<typeof SyncTokenRowSchema>,
): SyncTokenRecord {
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export const AuditRowSchema = z.object({
  id: z.number(),
  timestamp: z.string(),
  action: z.string(),
  domain: z.string().nullable(),
  item_id: z.string().nullable(),
  field: z.string().nullable(),
  detail: z.string(),
});

export function toAuditEntry(
  row: z.infer<typeof AuditRowSchema>,
): VaultAuditEntry {
  return {
    id: row.id,
    timestamp: row.timestamp,
    action: row.action,
    domain: row.domain,
    itemId: row.item_id,
    field: row.field,
    detail: row.detail,
  };
}
