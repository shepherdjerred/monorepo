import type { Database } from "bun:sqlite";
import { z } from "zod";
import { generateOpaqueId } from "./crypto.ts";
import { areEquivalentDomains } from "./domain.ts";
import type { AuditFn } from "./store-auth.ts";
import {
  GrantRowSchema,
  LeaseRowSchema,
  RequestRowSchema,
  toApprovalRequest,
  toDomainGrant,
  toVaultLease,
} from "./store-schema.ts";
import type {
  DomainGrant,
  VaultApprovalRequest,
  VaultItemKind,
  VaultLease,
  VaultSecretSlot,
} from "./types.ts";

const REQUEST_TTL_MS = 10 * 60 * 1000;
const LEASE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_PER_SESSION = 3;

export type ThrowErrorFn = (status: number, message: string) => never;

export class VaultRequestStore {
  private readonly db: Database;
  private readonly audit: AuditFn;
  private readonly fail: ThrowErrorFn;
  private readonly listeners = new Map<
    string,
    Set<(req: VaultApprovalRequest) => void>
  >();

  constructor(db: Database, audit: AuditFn, fail: ThrowErrorFn) {
    this.db = db;
    this.audit = audit;
    this.fail = fail;
  }

  private expireStaleRequests(): void {
    const now = new Date().toISOString();
    this.db
      .query(
        "UPDATE approval_requests SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND expires_at <= ?",
      )
      .run(now, now);
  }

  createOrReuseRequest(input: {
    readonly sessionId: string;
    readonly chatSessionId?: string | null | undefined;
    readonly tabId: string;
    readonly kind: VaultItemKind;
    readonly includeIdentity: boolean;
    readonly topUrl: string;
    readonly topOrigin: string;
    readonly domain: string;
    readonly reason: string;
  }): VaultApprovalRequest {
    this.expireStaleRequests();
    const existing = this.db
      .query(
        `SELECT * FROM approval_requests
         WHERE session_id = ? AND tab_id = ? AND kind = ? AND top_origin = ? AND status = 'pending'
         LIMIT 1`,
      )
      .get(input.sessionId, input.tabId, input.kind, input.topOrigin);
    if (existing !== null) {
      return toApprovalRequest(RequestRowSchema.parse(existing));
    }

    const pendingCount = z
      .object({ c: z.number() })
      .parse(
        this.db
          .query(
            "SELECT COUNT(*) AS c FROM approval_requests WHERE session_id = ? AND status = 'pending'",
          )
          .get(input.sessionId),
      ).c;
    if (pendingCount >= MAX_PENDING_PER_SESSION) {
      this.fail(
        429,
        `Too many pending vault requests for session (max ${String(MAX_PENDING_PER_SESSION)})`,
      );
    }

    const id = generateOpaqueId("req", 12);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + REQUEST_TTL_MS);
    this.db
      .query(
        `INSERT INTO approval_requests (
          id, session_id, chat_session_id, tab_id, kind, include_identity, top_url, top_origin,
          domain, reason, status, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.chatSessionId ?? null,
        input.tabId,
        input.kind,
        input.includeIdentity ? 1 : 0,
        input.topUrl,
        input.topOrigin,
        input.domain,
        input.reason,
        now.toISOString(),
        expiresAt.toISOString(),
      );
    const created = this.getRequest(id);
    if (created === null) this.fail(500, "Request insert failed");
    return created;
  }

  getRequest(id: string): VaultApprovalRequest | null {
    this.expireStaleRequests();
    const raw = this.db
      .query("SELECT * FROM approval_requests WHERE id = ?")
      .get(id);
    return raw === null ? null : toApprovalRequest(RequestRowSchema.parse(raw));
  }

  listPendingRequests(): VaultApprovalRequest[] {
    this.expireStaleRequests();
    return this.db
      .query(
        "SELECT * FROM approval_requests WHERE status = 'pending' ORDER BY created_at DESC",
      )
      .all()
      .map((r) => toApprovalRequest(RequestRowSchema.parse(r)));
  }

  approveRequest(input: {
    readonly requestId: string;
    readonly itemId: string;
    readonly identityItemId?: string | null | undefined;
    readonly fields: readonly VaultSecretSlot[];
    readonly rememberDays?: number | undefined;
    readonly grantScope?: "once" | "chat" | "30d" | undefined;
    readonly auditNote?: string | undefined;
  }): { readonly request: VaultApprovalRequest; readonly lease: VaultLease } {
    const req = this.getRequest(input.requestId);
    if (req === null) this.fail(404, "Request not found");
    if (req.status !== "pending") {
      this.fail(409, `Request is already ${req.status}`);
    }
    const now = new Date();
    const leaseId = generateOpaqueId("lease", 16);
    const leaseExpires = new Date(now.getTime() + LEASE_TTL_MS);

    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO leases (
            id, request_id, session_id, tab_id, kind, item_id, identity_item_id,
            domain, fields_json, field_counts_json, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        )
        .run(
          leaseId,
          req.id,
          req.sessionId,
          req.tabId,
          req.kind,
          input.itemId,
          input.identityItemId ?? null,
          req.domain,
          JSON.stringify(input.fields),
          now.toISOString(),
          leaseExpires.toISOString(),
        );
      this.db
        .query(
          `UPDATE approval_requests
           SET status = 'approved', lease_id = ?, fields_json = ?, resolved_at = ?
           WHERE id = ?`,
        )
        .run(leaseId, JSON.stringify(input.fields), now.toISOString(), req.id);
      if (
        req.kind === "login" &&
        input.grantScope === "chat" &&
        req.chatSessionId !== null
      ) {
        const grantExp = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        this.db
          .query(
            `INSERT INTO chat_login_grants (id, chat_session_id, domain, item_id, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(chat_session_id, domain, item_id) DO UPDATE SET expires_at = excluded.expires_at`,
          )
          .run(
            generateOpaqueId("cgrt", 8),
            req.chatSessionId,
            req.domain,
            input.itemId,
            now.toISOString(),
            grantExp.toISOString(),
          );
      } else if (
        req.kind === "login" &&
        ((input.rememberDays !== undefined && input.rememberDays > 0) ||
          input.grantScope === "30d")
      ) {
        const days =
          input.rememberDays !== undefined && input.rememberDays > 0
            ? input.rememberDays
            : 30;
        const grantExp = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
        this.db
          .query(
            `INSERT INTO domain_grants (id, domain, item_id, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(domain, item_id) DO UPDATE SET expires_at = excluded.expires_at`,
          )
          .run(
            generateOpaqueId("grt", 8),
            req.domain,
            input.itemId,
            now.toISOString(),
            grantExp.toISOString(),
          );
      }
    });
    tx();
    this.audit({
      action: "request_approved",
      domain: req.domain,
      itemId: input.itemId,
      detail:
        input.auditNote === undefined || input.auditNote.length === 0
          ? `kind=${req.kind} lease=${leaseId}`
          : `kind=${req.kind} lease=${leaseId} ${input.auditNote}`,
    });
    const updatedReq = this.getRequest(req.id);
    const lease = this.getLease(leaseId);
    if (updatedReq === null || lease === null) {
      this.fail(500, "Failed to read approved lease");
    }
    this.notifyListeners(updatedReq);
    return { request: updatedReq, lease };
  }

  denyRequest(requestId: string): VaultApprovalRequest {
    const req = this.getRequest(requestId);
    if (req === null) this.fail(404, "Request not found");
    if (req.status !== "pending") return req;
    this.db
      .query(
        "UPDATE approval_requests SET status = 'denied', resolved_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), requestId);
    this.audit({
      action: "request_denied",
      domain: req.domain,
      detail: `kind=${req.kind}`,
    });
    const updated = this.getRequest(requestId);
    if (updated === null) this.fail(500, "Failed to read denied request");
    this.notifyListeners(updated);
    return updated;
  }

  waitForRequest(
    requestId: string,
    timeoutMs: number,
  ): Promise<VaultApprovalRequest | null> {
    const current = this.getRequest(requestId);
    if (current?.status !== "pending") return Promise.resolve(current);
    return new Promise((resolve) => {
      let set = this.listeners.get(requestId);
      if (set === undefined) {
        set = new Set();
        this.listeners.set(requestId, set);
      }
      const onUpdate = (updated: VaultApprovalRequest) => {
        clearTimeout(timer);
        set.delete(onUpdate);
        resolve(updated);
      };
      const timer = setTimeout(() => {
        set.delete(onUpdate);
        resolve(this.getRequest(requestId));
      }, timeoutMs);
      set.add(onUpdate);
    });
  }

  private notifyListeners(req: VaultApprovalRequest): void {
    const set = this.listeners.get(req.id);
    if (set === undefined) return;
    const copy = [...set];
    this.listeners.delete(req.id);
    for (const listener of copy) listener(req);
  }

  getLease(id: string): VaultLease | null {
    const raw = this.db.query("SELECT * FROM leases WHERE id = ?").get(id);
    return raw === null ? null : toVaultLease(LeaseRowSchema.parse(raw));
  }

  incrementLeaseFieldCount(leaseId: string, field: VaultSecretSlot): number {
    const lease = this.getLease(leaseId);
    if (lease === null) this.fail(404, "Lease not found");
    const nextCounts: Record<string, number> = { ...lease.fieldCounts };
    const next = (nextCounts[field] ?? 0) + 1;
    nextCounts[field] = next;
    this.db
      .query("UPDATE leases SET field_counts_json = ? WHERE id = ?")
      .run(JSON.stringify(nextCounts), leaseId);
    return next;
  }

  findActiveLoginGrant(
    domain: string,
    chatSessionId?: string | null,
  ): DomainGrant | null {
    const now = new Date().toISOString();
    if (chatSessionId !== undefined && chatSessionId !== null) {
      const chatRows = this.db
        .query(
          `SELECT g.id, g.domain, g.item_id, g.chat_session_id, i.title, i.hint, g.created_at, g.expires_at
           FROM chat_login_grants g
           JOIN vault_items i ON i.id = g.item_id
           WHERE g.chat_session_id = ? AND g.expires_at > ? AND i.kind = 'login' AND i.policy != 'deny'`,
        )
        .all(chatSessionId, now)
        .map((r) => toDomainGrant(GrantRowSchema.parse(r)));
      const chatMatch = chatRows.find((g) =>
        areEquivalentDomains(g.domain, domain),
      );
      if (chatMatch !== undefined) return chatMatch;
    }
    const rows = this.db
      .query(
        `SELECT g.id, g.domain, g.item_id, NULL AS chat_session_id, i.title, i.hint, g.created_at, g.expires_at
         FROM domain_grants g
         JOIN vault_items i ON i.id = g.item_id
         WHERE g.expires_at > ? AND i.kind = 'login' AND i.policy != 'deny'`,
      )
      .all(now)
      .map((r) => toDomainGrant(GrantRowSchema.parse(r)));
    return rows.find((g) => areEquivalentDomains(g.domain, domain)) ?? null;
  }

  listDomainGrants(): DomainGrant[] {
    const now = new Date().toISOString();
    const globalGrants = this.db
      .query(
        `SELECT g.id, g.domain, g.item_id, NULL AS chat_session_id, i.title, i.hint, g.created_at, g.expires_at
         FROM domain_grants g
         JOIN vault_items i ON i.id = g.item_id
         WHERE g.expires_at > ?
         ORDER BY g.created_at DESC`,
      )
      .all(now)
      .map((r) => toDomainGrant(GrantRowSchema.parse(r)));
    const chatGrants = this.db
      .query(
        `SELECT g.id, g.domain, g.item_id, g.chat_session_id, i.title, i.hint, g.created_at, g.expires_at
         FROM chat_login_grants g
         JOIN vault_items i ON i.id = g.item_id
         WHERE g.expires_at > ?
         ORDER BY g.created_at DESC`,
      )
      .all(now)
      .map((r) => toDomainGrant(GrantRowSchema.parse(r)));
    return [...chatGrants, ...globalGrants];
  }

  revokeDomainGrant(id: string): void {
    this.db.query("DELETE FROM domain_grants WHERE id = ?").run(id);
    this.db.query("DELETE FROM chat_login_grants WHERE id = ?").run(id);
    this.audit({ action: "grant_revoked", detail: id });
  }
}
