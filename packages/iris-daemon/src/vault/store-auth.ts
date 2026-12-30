import type { Database } from "bun:sqlite";
import { z } from "zod";
import { generateOpaqueId, generateToken, sha256Hex } from "./crypto.ts";
import {
  PasskeyRowSchema,
  SyncTokenRowSchema,
  toStoredPasskey,
  toSyncToken,
} from "./store-schema.ts";
import type { StoredPasskey, SyncTokenRecord } from "./types.ts";

const OPERATOR_SESSION_TTL_MS = 10 * 60 * 1000;

export type AuditFn = (entry: {
  readonly action: string;
  readonly domain?: string | null | undefined;
  readonly itemId?: string | null | undefined;
  readonly field?: string | null | undefined;
  readonly detail: string;
}) => void;

export class VaultAuthStore {
  private readonly db: Database;
  private readonly audit: AuditFn;

  constructor(db: Database, audit: AuditFn) {
    this.db = db;
    this.audit = audit;
  }

  listPasskeys(): StoredPasskey[] {
    return this.db
      .query("SELECT * FROM passkeys ORDER BY created_at ASC")
      .all()
      .map((r) => toStoredPasskey(PasskeyRowSchema.parse(r)));
  }

  getPasskey(id: string): StoredPasskey | null {
    const raw = this.db.query("SELECT * FROM passkeys WHERE id = ?").get(id);
    return raw === null ? null : toStoredPasskey(PasskeyRowSchema.parse(raw));
  }

  savePasskey(input: {
    readonly id: string;
    readonly label: string;
    readonly publicKeyB64: string;
    readonly counter: number;
    readonly transports: readonly string[];
    readonly deviceType: string;
    readonly backedUp: boolean;
    readonly aaguid: string;
  }): void {
    this.db
      .query(
        `INSERT INTO passkeys (
          id, label, credential_public_key, counter, transports_json,
          device_type, backed_up, aaguid, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.label,
        input.publicKeyB64,
        input.counter,
        JSON.stringify(input.transports),
        input.deviceType,
        input.backedUp ? 1 : 0,
        input.aaguid,
        new Date().toISOString(),
      );
    this.audit({ action: "passkey_enrolled", detail: input.label });
  }

  updatePasskeyCounter(id: string, counter: number): void {
    this.db
      .query("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
      .run(counter, new Date().toISOString(), id);
  }

  deletePasskey(id: string, onLastPasskey: () => never): void {
    if (this.listPasskeys().length <= 1) onLastPasskey();
    this.db.query("DELETE FROM passkeys WHERE id = ?").run(id);
    this.audit({ action: "passkey_deleted", detail: id });
  }

  saveChallenge(input: {
    readonly challenge: string;
    readonly purpose: string;
    readonly requestId?: string | undefined;
    readonly payloadHash?: string | undefined;
    readonly ttlMs?: number | undefined;
  }): string {
    const id = generateOpaqueId("chg", 16);
    const expiresAt = new Date(
      Date.now() + (input.ttlMs ?? 5 * 60 * 1000),
    ).toISOString();
    this.db
      .query(
        `INSERT INTO webauthn_challenges (id, challenge, purpose, request_id, payload_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.challenge,
        input.purpose,
        input.requestId ?? null,
        input.payloadHash ?? "",
        expiresAt,
      );
    return id;
  }

  consumeChallenge(id: string): {
    readonly challenge: string;
    readonly purpose: string;
    readonly requestId: string | null;
    readonly payloadHash: string;
  } | null {
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      const row = this.db
        .query(
          "SELECT challenge, purpose, request_id, payload_hash, expires_at FROM webauthn_challenges WHERE id = ?",
        )
        .get(id);
      this.db.query("DELETE FROM webauthn_challenges WHERE id = ?").run(id);
      if (row === null) return null;
      const parsed = z
        .object({
          challenge: z.string(),
          purpose: z.string(),
          request_id: z.string().nullable(),
          payload_hash: z.string(),
          expires_at: z.string(),
        })
        .parse(row);
      if (parsed.expires_at < now) return null;
      return {
        challenge: parsed.challenge,
        purpose: parsed.purpose,
        requestId: parsed.request_id,
        payloadHash: parsed.payload_hash,
      };
    });
    return tx();
  }

  createBootstrapToken(ttlMinutes = 15): {
    readonly id: string;
    readonly token: string;
  } {
    const id = generateOpaqueId("boot", 8);
    const token = generateToken("iv_boot");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
    this.db
      .query(
        "INSERT INTO bootstrap_tokens (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, sha256Hex(token), now.toISOString(), expiresAt.toISOString());
    return { id, token };
  }

  verifyBootstrapToken(rawToken: string): boolean {
    const now = new Date().toISOString();
    const row = this.db
      .query(
        "SELECT id FROM bootstrap_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .get(sha256Hex(rawToken.trim()), now);
    return row !== null;
  }

  consumeBootstrapToken(rawToken: string): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .query(
        "UPDATE bootstrap_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
      )
      .run(now, sha256Hex(rawToken.trim()), now);
    return res.changes === 1;
  }

  createSyncToken(label: string): {
    readonly id: string;
    readonly token: string;
  } {
    const id = generateOpaqueId("st", 8);
    const token = generateToken("iv_sync");
    this.db
      .query(
        "INSERT INTO sync_tokens (id, label, token_hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        id,
        label.trim() || "MacBook",
        sha256Hex(token),
        new Date().toISOString(),
      );
    this.audit({ action: "sync_token_created", detail: label });
    return { id, token };
  }

  verifySyncToken(rawToken: string): string | null {
    const row = this.db
      .query(
        "SELECT id FROM sync_tokens WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .get(sha256Hex(rawToken.trim()));
    if (row === null) return null;
    const { id } = z.object({ id: z.string() }).parse(row);
    this.db
      .query("UPDATE sync_tokens SET last_used_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    return id;
  }

  listSyncTokens(): SyncTokenRecord[] {
    return this.db
      .query(
        "SELECT id, label, created_at, last_used_at, revoked_at FROM sync_tokens ORDER BY created_at DESC",
      )
      .all()
      .map((r) => toSyncToken(SyncTokenRowSchema.parse(r)));
  }

  revokeSyncToken(id: string): void {
    this.db
      .query("UPDATE sync_tokens SET revoked_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    this.audit({ action: "sync_token_revoked", detail: id });
  }

  createOperatorSession(): string {
    const id = generateOpaqueId("os", 8);
    const token = generateToken("iv_op");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OPERATOR_SESSION_TTL_MS);
    this.db
      .query(
        "INSERT INTO operator_sessions (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(id, sha256Hex(token), now.toISOString(), expiresAt.toISOString());
    return token;
  }

  verifyOperatorSession(rawToken: string | null | undefined): boolean {
    if (rawToken === null || rawToken === undefined || rawToken.length === 0) {
      return false;
    }
    const row = this.db
      .query(
        "SELECT id FROM operator_sessions WHERE token_hash = ? AND expires_at > ?",
      )
      .get(sha256Hex(rawToken), new Date().toISOString());
    return row !== null;
  }
}
