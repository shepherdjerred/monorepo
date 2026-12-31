import { Database } from "bun:sqlite";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { decryptVaultPayload, encryptVaultPayload } from "./crypto.ts";
import { areEquivalentDomains } from "./domain.ts";
import { checkCoreBlocklistSyncedItem } from "./op-blocklist.ts";
import { VaultPermissionStore } from "./store-permissions.ts";
import { VaultAuthStore } from "./store-auth.ts";
import { VaultRequestStore } from "./store-requests.ts";
import {
  AuditRowSchema,
  ItemRowSchema,
  toAuditEntry,
  toItemSummary,
  VAULT_SCHEMA_SQL,
} from "./store-schema.ts";
import type {
  SyncItemInput,
  VaultAuditEntry,
  VaultItemKind,
  VaultItemPolicy,
  VaultItemSummary,
  VaultPayload,
} from "./types.ts";

export class VaultStoreError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function throwVaultStoreError(status: number, message: string): never {
  throw new VaultStoreError(status, message);
}

export class VaultStore {
  private readonly db: Database;
  private readonly masterKey: Buffer;
  readonly auth: VaultAuthStore;
  readonly requests: VaultRequestStore;
  readonly permissions: VaultPermissionStore;

  private constructor(db: Database, masterKey: Buffer) {
    this.db = db;
    this.masterKey = masterKey;
    const audit = (entry: {
      readonly action: string;
      readonly domain?: string | null | undefined;
      readonly itemId?: string | null | undefined;
      readonly field?: string | null | undefined;
      readonly detail: string;
    }) => {
      this.appendAudit(entry);
    };
    this.auth = new VaultAuthStore(db, audit);
    this.requests = new VaultRequestStore(db, audit, throwVaultStoreError);
    this.permissions = new VaultPermissionStore(
      db,
      audit,
      throwVaultStoreError,
    );
  }

  static async open(dbPath: string, masterKey: Buffer): Promise<VaultStore> {
    if (dbPath !== ":memory:") {
      await mkdir(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    const db = new Database(dbPath, { create: true });
    db.run("PRAGMA journal_mode = WAL;");
    db.run("PRAGMA foreign_keys = ON;");
    for (const stmt of VAULT_SCHEMA_SQL.split(";\n\n")) {
      const sql = stmt.trim();
      if (sql.length > 0) db.run(sql);
    }
    const reqCols = db
      .query<{ name: string }, []>("PRAGMA table_info(approval_requests)")
      .all();
    if (!reqCols.some((col) => col.name === "chat_session_id")) {
      db.run("ALTER TABLE approval_requests ADD COLUMN chat_session_id TEXT;");
    }
    if (dbPath !== ":memory:") {
      await chmod(dbPath, 0o600).catch(() => {
        return;
      });
    }
    return new VaultStore(db, masterKey);
  }

  close(): void {
    this.db.close();
  }

  upsertSyncedItems(
    items: readonly SyncItemInput[],
    forcePrune = false,
  ): {
    readonly upserted: number;
    readonly pruned: number;
    readonly blocked: number;
  } {
    const allowed: SyncItemInput[] = [];
    let blocked = 0;
    for (const item of items) {
      if (checkCoreBlocklistSyncedItem(item) !== null) {
        blocked += 1;
        continue;
      }
      allowed.push(item);
    }

    const existingIds = this.db
      .query("SELECT id FROM vault_items")
      .all()
      .map((r) => z.object({ id: z.string() }).parse(r).id);
    const incomingIds = new Set(allowed.map((i) => i.id));
    const toPrune = existingIds.filter((id) => !incomingIds.has(id));

    if (!forcePrune) {
      if (existingIds.length > 0 && allowed.length === 0) {
        throw new VaultStoreError(
          409,
          "Anti-wipe breaker: refusing to wipe non-empty vault with 0 items (pass forcePrune to override)",
        );
      }
      if (existingIds.length >= 10 && toPrune.length * 2 > existingIds.length) {
        throw new VaultStoreError(
          409,
          `Anti-wipe breaker: refusing to prune ${String(toPrune.length)} of ${String(existingIds.length)} items (>50%) without forcePrune`,
        );
      }
    }

    const now = new Date().toISOString();
    const upsertStmt = this.db.query(`
      INSERT INTO vault_items (
        id, kind, title, domains_json, hint, tags_json, has_totp,
        policy, encrypted_payload, op_updated_at, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ask', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        title = excluded.title,
        domains_json = excluded.domains_json,
        hint = excluded.hint,
        tags_json = excluded.tags_json,
        has_totp = excluded.has_totp,
        encrypted_payload = excluded.encrypted_payload,
        op_updated_at = excluded.op_updated_at,
        synced_at = excluded.synced_at
    `);
    const deleteStmt = this.db.query("DELETE FROM vault_items WHERE id = ?");

    const tx = this.db.transaction(() => {
      for (const item of allowed) {
        const encrypted = encryptVaultPayload(
          this.masterKey,
          item.id,
          item.kind,
          item.payload,
        );
        const hasTotp =
          item.payload.kind === "login" && item.payload.totpUri !== undefined
            ? 1
            : 0;
        upsertStmt.run(
          item.id,
          item.kind,
          item.title,
          JSON.stringify(item.domains),
          item.hint,
          JSON.stringify(item.tags),
          hasTotp,
          encrypted,
          item.opUpdatedAt,
          now,
        );
      }
      for (const id of toPrune) {
        deleteStmt.run(id);
        this.db.query("DELETE FROM domain_grants WHERE item_id = ?").run(id);
        this.db.query("DELETE FROM permissions WHERE item_id = ?").run(id);
      }
    });
    tx();
    this.appendAudit({
      action: "sync",
      detail: `upserted=${String(allowed.length)} pruned=${String(toPrune.length)} blocked=${String(blocked)}`,
    });
    return { upserted: allowed.length, pruned: toPrune.length, blocked };
  }

  listItems(kind?: VaultItemKind): VaultItemSummary[] {
    const rows =
      kind === undefined
        ? this.db
            .query(
              "SELECT * FROM vault_items ORDER BY kind, title COLLATE NOCASE",
            )
            .all()
        : this.db
            .query(
              "SELECT * FROM vault_items WHERE kind = ? ORDER BY title COLLATE NOCASE",
            )
            .all(kind);
    return rows.map((r) => toItemSummary(ItemRowSchema.parse(r)));
  }

  listMatchingLogins(domain: string): VaultItemSummary[] {
    return this.listItems("login").filter(
      (item) =>
        item.policy !== "deny" &&
        item.domains.some((d) => areEquivalentDomains(d, domain)),
    );
  }

  getDecryptedItem(id: string): {
    readonly summary: VaultItemSummary;
    readonly payload: VaultPayload;
  } | null {
    const raw = this.db.query("SELECT * FROM vault_items WHERE id = ?").get(id);
    if (raw === null) return null;
    const row = ItemRowSchema.parse(raw);
    return {
      summary: toItemSummary(row),
      payload: decryptVaultPayload(
        this.masterKey,
        row.id,
        row.kind,
        row.encrypted_payload,
      ),
    };
  }

  setItemPolicy(id: string, policy: VaultItemPolicy): void {
    const res = this.db
      .query("UPDATE vault_items SET policy = ? WHERE id = ?")
      .run(policy, id);
    if (res.changes === 0) throw new VaultStoreError(404, "Item not found");
    if (policy === "deny") {
      this.db.query("DELETE FROM domain_grants WHERE item_id = ?").run(id);
      this.db.query("DELETE FROM permissions WHERE item_id = ?").run(id);
      this.db
        .query(
          "UPDATE leases SET revoked_at = ? WHERE item_id = ? AND revoked_at IS NULL",
        )
        .run(new Date().toISOString(), id);
    }
    this.appendAudit({
      action: "policy_change",
      itemId: id,
      detail: `policy=${policy}`,
    });
  }

  resetEnrollment(wipeItems = false): void {
    const tx = this.db.transaction(() => {
      this.db.run("DELETE FROM passkeys");
      this.db.run("DELETE FROM webauthn_challenges");
      this.db.run("DELETE FROM operator_sessions");
      this.db.run("DELETE FROM domain_grants");
      this.db.run("DELETE FROM chat_login_grants");
      this.db.run("DELETE FROM permissions");
      this.db
        .query("UPDATE leases SET revoked_at = ? WHERE revoked_at IS NULL")
        .run(new Date().toISOString());
      if (wipeItems) {
        this.db.run("DELETE FROM vault_items");
        this.db.run("DELETE FROM sync_tokens");
      }
    });
    tx();
    this.appendAudit({
      action: "reset_enrollment",
      detail: `wipeItems=${String(wipeItems)}`,
    });
  }

  appendAudit(entry: {
    readonly action: string;
    readonly domain?: string | null | undefined;
    readonly itemId?: string | null | undefined;
    readonly field?: string | null | undefined;
    readonly detail: string;
  }): void {
    this.db
      .query(
        "INSERT INTO audit_log (timestamp, action, domain, item_id, field, detail) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        new Date().toISOString(),
        entry.action,
        entry.domain ?? null,
        entry.itemId ?? null,
        entry.field ?? null,
        entry.detail,
      );
  }

  listAudit(limit = 50): VaultAuditEntry[] {
    return this.db
      .query("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?")
      .all(limit)
      .map((r) => toAuditEntry(AuditRowSchema.parse(r)));
  }

  // Convenience pass-throughs preserving clean callers across vault modules.
  listPasskeys = () => this.auth.listPasskeys();
  getPasskey = (id: string) => this.auth.getPasskey(id);
  savePasskey = (i: Parameters<VaultAuthStore["savePasskey"]>[0]) => {
    this.auth.savePasskey(i);
  };
  updatePasskeyCounter = (id: string, c: number) => {
    this.auth.updatePasskeyCounter(id, c);
  };
  deletePasskey = (id: string) => {
    this.auth.deletePasskey(id, () => {
      throw new VaultStoreError(
        400,
        "Cannot delete the last enrolled passkey (use root CLI reset-enrollment for recovery)",
      );
    });
  };
  saveChallenge = (i: Parameters<VaultAuthStore["saveChallenge"]>[0]) =>
    this.auth.saveChallenge(i);
  consumeChallenge = (id: string) => this.auth.consumeChallenge(id);
  createBootstrapToken = (ttl?: number) => this.auth.createBootstrapToken(ttl);
  verifyBootstrapToken = (t: string) => this.auth.verifyBootstrapToken(t);
  consumeBootstrapToken = (t: string) => this.auth.consumeBootstrapToken(t);
  createSyncToken = (label: string) => this.auth.createSyncToken(label);
  verifySyncToken = (t: string) => this.auth.verifySyncToken(t);
  listSyncTokens = () => this.auth.listSyncTokens();
  revokeSyncToken = (id: string) => {
    this.auth.revokeSyncToken(id);
  };
  createOperatorSession = () => this.auth.createOperatorSession();
  verifyOperatorSession = (t: string | null | undefined) =>
    this.auth.verifyOperatorSession(t);

  createOrReuseRequest = (
    i: Parameters<VaultRequestStore["createOrReuseRequest"]>[0],
  ) => this.requests.createOrReuseRequest(i);
  getRequest = (id: string) => this.requests.getRequest(id);
  listPendingRequests = () => this.requests.listPendingRequests();
  approveRequest = (i: Parameters<VaultRequestStore["approveRequest"]>[0]) =>
    this.requests.approveRequest(i);
  denyRequest = (id: string) => this.requests.denyRequest(id);
  waitForRequest = (id: string, ms: number) =>
    this.requests.waitForRequest(id, ms);
  getLease = (id: string) => this.requests.getLease(id);
  incrementLeaseFieldCount = (
    id: string,
    field: Parameters<VaultRequestStore["incrementLeaseFieldCount"]>[1],
  ) => this.requests.incrementLeaseFieldCount(id, field);
  findActiveLoginGrant = (d: string, chatSessionId?: string | null) =>
    this.requests.findActiveLoginGrant(d, chatSessionId);
  listDomainGrants = () => this.requests.listDomainGrants();
  revokeDomainGrant = (id: string) => {
    this.requests.revokeDomainGrant(id);
  };
}
