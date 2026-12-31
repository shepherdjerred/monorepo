import { appendFile } from "node:fs/promises";
import path from "node:path";
import type { ApprovalDecision } from "@shepherdjerred/iris-protocol/approvals";

/** An approval someone still has to answer, and the tool call waiting for it. */
export type WaitingApproval = {
  readonly id: string;
  readonly sessionId: string;
  readonly toolCallId?: string | undefined;
  readonly createdAt: string;
};

/**
 * What the daemon remembers about approvals: how many are waiting, and a log.
 * The approvals themselves live in the vault.
 */
export class ApprovalLog {
  private readonly approvalsDir: string;
  private readonly waiting = new Map<string, WaitingApproval>();

  constructor(approvalsDir: string) {
    this.approvalsDir = approvalsDir;
  }

  get pendingCount(): number {
    return this.waiting.size;
  }

  listPending(): readonly WaitingApproval[] {
    return [...this.waiting.values()];
  }

  markPending(approval: WaitingApproval): void {
    this.waiting.set(approval.id, approval);
  }

  markResolved(approvalId: string): void {
    this.waiting.delete(approvalId);
  }

  async appendAudit(entry: {
    readonly approvalId: string;
    readonly sessionId: string;
    readonly summary: string;
    readonly items: readonly string[];
    readonly decision: ApprovalDecision;
  }): Promise<void> {
    await appendFile(
      path.join(this.approvalsDir, "audit.jsonl"),
      `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`,
      "utf8",
    );
  }
}
