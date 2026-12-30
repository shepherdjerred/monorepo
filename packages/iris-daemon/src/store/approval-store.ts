import type { Database } from "bun:sqlite";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalPolicyRuleSchema,
  ApprovalRequestSchema,
  type ApprovalDecision,
  type ApprovalPolicyRule,
  type ApprovalRequest,
} from "@shepherdjerred/iris-protocol/approvals";

export class ApprovalSqliteStore {
  private readonly db: Database;
  private readonly approvalsDir: string;

  constructor(db: Database, approvalsDir: string) {
    this.db = db;
    this.approvalsDir = approvalsDir;
  }

  initTables(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        request_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS approval_rules (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        session_id TEXT,
        expires_at TEXT,
        rule_json TEXT NOT NULL
      );
    `);
    const cols = this.db
      .query<{ name: string }, []>("PRAGMA table_info(approval_rules)")
      .all();
    if (!cols.some((col) => col.name === "session_id")) {
      this.db.run("ALTER TABLE approval_rules ADD COLUMN session_id TEXT;");
    }
    if (!cols.some((col) => col.name === "expires_at")) {
      this.db.run("ALTER TABLE approval_rules ADD COLUMN expires_at TEXT;");
    }
    this.db.run(`
      CREATE TABLE IF NOT EXISTS vault_request_sessions (
        request_id TEXT PRIMARY KEY,
        chat_session_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  saveVaultRequestSession(requestId: string, chatSessionId: string): void {
    this.db
      .query(
        "INSERT OR REPLACE INTO vault_request_sessions (request_id, chat_session_id, created_at) VALUES (?, ?, ?)",
      )
      .run(requestId, chatSessionId, new Date().toISOString());
  }

  getVaultRequestSession(requestId: string): string | null {
    const row = this.db
      .query<{ chat_session_id: string }, [string]>(
        "SELECT chat_session_id FROM vault_request_sessions WHERE request_id = ?",
      )
      .get(requestId);
    return row?.chat_session_id ?? null;
  }

  deleteSessionRules(sessionId: string): void {
    this.db
      .query("DELETE FROM approval_rules WHERE session_id = ?")
      .run(sessionId);
    this.db
      .query("DELETE FROM vault_request_sessions WHERE chat_session_id = ?")
      .run(sessionId);
  }

  saveApproval(req: ApprovalRequest): void {
    this.db
      .query(
        "INSERT OR REPLACE INTO approvals (id, session_id, status, request_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        req.id,
        req.sessionId,
        req.status,
        JSON.stringify(req),
        req.createdAt,
      );
  }

  listPendingApprovals(): readonly ApprovalRequest[] {
    const rows = this.db
      .query<{ request_json: string }, []>(
        "SELECT request_json FROM approvals WHERE status = 'pending' ORDER BY created_at DESC",
      )
      .all();
    return rows.map((row) =>
      ApprovalRequestSchema.parse(JSON.parse(row.request_json)),
    );
  }

  getApproval(approvalId: string): ApprovalRequest | null {
    const row = this.db
      .query<{ request_json: string }, [string]>(
        "SELECT request_json FROM approvals WHERE id = ?",
      )
      .get(approvalId);
    if (row === null) return null;
    return ApprovalRequestSchema.parse(JSON.parse(row.request_json));
  }

  pruneExpiredRules(nowIso = new Date().toISOString()): void {
    this.db
      .query(
        "DELETE FROM approval_rules WHERE expires_at IS NOT NULL AND expires_at <= ?",
      )
      .run(nowIso);
  }

  savePolicyRule(rule: ApprovalPolicyRule): void {
    this.db
      .query(
        "INSERT OR REPLACE INTO approval_rules (id, kind, scope_key, session_id, expires_at, rule_json) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        rule.id,
        rule.kind,
        rule.scopeKey,
        rule.sessionId ?? null,
        rule.expiresAt ?? null,
        JSON.stringify(rule),
      );
  }

  findPolicyRule(
    kind: ApprovalPolicyRule["kind"],
    scopeKey: string,
    sessionId?: string,
    nowIso = new Date().toISOString(),
  ): ApprovalPolicyRule | null {
    this.pruneExpiredRules(nowIso);
    const row =
      sessionId === undefined
        ? this.db
            .query<{ rule_json: string }, [string, string]>(
              "SELECT rule_json FROM approval_rules WHERE kind = ? AND scope_key = ? AND session_id IS NULL LIMIT 1",
            )
            .get(kind, scopeKey)
        : this.db
            .query<{ rule_json: string }, [string, string, string]>(
              "SELECT rule_json FROM approval_rules WHERE kind = ? AND scope_key = ? AND (session_id = ? OR session_id IS NULL) ORDER BY session_id IS NULL ASC LIMIT 1",
            )
            .get(kind, scopeKey, sessionId);
    if (row === null) return null;
    return ApprovalPolicyRuleSchema.parse(JSON.parse(row.rule_json));
  }

  hasPolicyRule(
    kind: ApprovalPolicyRule["kind"],
    scopeKey: string,
    sessionId?: string,
  ): boolean {
    return this.findPolicyRule(kind, scopeKey, sessionId) !== null;
  }

  listPolicyRules(
    nowIso = new Date().toISOString(),
  ): readonly ApprovalPolicyRule[] {
    this.pruneExpiredRules(nowIso);
    const rows = this.db
      .query<{ rule_json: string }, []>(
        "SELECT rule_json FROM approval_rules ORDER BY id DESC",
      )
      .all();
    return rows.map((row) =>
      ApprovalPolicyRuleSchema.parse(JSON.parse(row.rule_json)),
    );
  }

  revokePolicyRule(ruleId: string): void {
    this.db.query("DELETE FROM approval_rules WHERE id = ?").run(ruleId);
  }

  async appendAudit(
    request: ApprovalRequest,
    decision: ApprovalDecision,
  ): Promise<void> {
    const entry = {
      timestamp: new Date().toISOString(),
      approvalId: request.id,
      sessionId: request.sessionId,
      kind: request.kind,
      scopeKey: request.scopeKey,
      summary: request.summary,
      decision,
    };
    await appendFile(
      path.join(this.approvalsDir, "audit.jsonl"),
      `${JSON.stringify(entry)}\n`,
      "utf8",
    );
  }
}
