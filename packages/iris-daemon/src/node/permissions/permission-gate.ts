import type { ApprovalKind } from "@shepherdjerred/iris-protocol/approval-kinds";
import type {
  ApprovalDecision,
  BrokerRequest,
} from "@shepherdjerred/iris-protocol/approvals";
import type {
  ActionItem,
  Permission,
  PermissionDuration,
  PermissionTask,
  TaskItem,
} from "@shepherdjerred/iris-protocol/permissions";
import { clip } from "#src/node/permissions/action-item.ts";
import type { PermissionVault } from "#src/node/permissions/vault-client.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const TITLE_LIMIT = 200;

export type AskContext = Pick<BrokerRequest, "sessionId" | "toolCallId">;

export type AskOutcome =
  | {
      readonly allowed: true;
      readonly decision: ApprovalDecision;
      readonly approvalId: string;
    }
  | {
      readonly allowed: false;
      readonly decision?: ApprovalDecision;
      readonly approvalId?: string;
      readonly error: string;
    };

const DECISION_BY_DURATION: Readonly<
  Record<PermissionDuration, ApprovalDecision>
> = {
  once: "approve_once",
  chat: "approve_chat",
  all_30d: "approve_30d",
  always: "always_allow",
};

export function decisionFor(permission: Permission): ApprovalDecision {
  if (permission.chatId !== null) return "approve_chat";
  return permission.expiresAt === null ? "always_allow" : "approve_30d";
}

const KIND_BY_FILL = {
  login: "vault_login",
  card: "vault_card",
  identity: "vault_identity",
} as const;

function kindOf(item: TaskItem | undefined): ApprovalKind {
  if (item === undefined) throw new Error("An approval needs an item");
  return item.type === "action" ? item.kind : KIND_BY_FILL[item.kind];
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Decides whether Iris may do something: an earlier approval covers it, or the
 * person approves it now. The vault holds the approvals, so a changed Iris
 * database grants nothing, and with no vault everything here is refused.
 */
export class PermissionGate {
  readonly vault: PermissionVault;
  private readonly store: FileSqliteSessionStore;
  private readonly getActiveMessageId:
    | ((sessionId: string) => string | undefined)
    | undefined;

  constructor(options: {
    readonly vault: PermissionVault;
    readonly store: FileSqliteSessionStore;
    readonly getActiveMessageId?:
      | ((sessionId: string) => string | undefined)
      | undefined;
  }) {
    this.vault = options.vault;
    this.store = options.store;
    this.getActiveMessageId = options.getActiveMessageId;
  }

  /** No vault means nothing can be waiting, so the page still loads. */
  async listPendingTasks(): Promise<PermissionTask[]> {
    try {
      return await this.vault.listPendingTasks();
    } catch {
      return [];
    }
  }

  private async record(
    ctx: AskContext,
    task: PermissionTask,
    change:
      | { readonly type: "approval_requested" }
      | {
          readonly type: "approval_resolved";
          readonly decision: ApprovalDecision;
        },
  ): Promise<void> {
    const [first] = task.items;
    const scopeKey = first?.type === "action" ? first.scopeKey : first?.domain;
    if (this.store.getSession(ctx.sessionId) !== null) {
      const messageId = this.getActiveMessageId?.(ctx.sessionId);
      await this.store.appendEvent({
        seq: this.store.nextSeq(ctx.sessionId),
        eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
        sessionId: ctx.sessionId,
        timestamp: new Date().toISOString(),
        approvalId: task.id,
        ...(messageId === undefined ? {} : { messageId }),
        ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
        scopeKey: scopeKey ?? task.id,
        ...(change.type === "approval_requested"
          ? {
              type: change.type,
              kind: kindOf(first),
              summary: task.title,
              details: { items: task.items.length },
            }
          : change),
      });
    }
    if (change.type === "approval_resolved") {
      await this.store.approvals.appendAudit({
        approvalId: task.id,
        sessionId: ctx.sessionId,
        summary: task.title,
        items: task.items.map((item) =>
          item.type === "action" ? item.label : `${item.kind}: ${item.domain}`,
        ),
        decision: change.decision,
      });
    }
  }

  /** Asks the person for everything in the list at once. */
  async askForTask(
    ctx: AskContext,
    title: string,
    items: TaskItem[],
  ): Promise<AskOutcome> {
    try {
      const task = await this.vault.createTask({
        chatId: ctx.sessionId,
        title: clip(title, TITLE_LIMIT),
        items,
      });
      const { approvals } = this.store;
      approvals.markPending({
        id: task.id,
        sessionId: ctx.sessionId,
        toolCallId: ctx.toolCallId,
        createdAt: task.createdAt,
      });
      try {
        await this.record(ctx, task, { type: "approval_requested" });
        const settled = await this.vault.waitForTask(task.id);
        const decision: ApprovalDecision =
          settled.status === "approved" && settled.duration !== null
            ? DECISION_BY_DURATION[settled.duration]
            : settled.status === "denied"
              ? "deny"
              : "expired";
        // First, so a listener to the event no longer sees it waiting.
        approvals.markResolved(task.id);
        await this.record(ctx, settled, {
          type: "approval_resolved",
          decision,
        });
        if (decision === "deny" || decision === "expired") {
          return {
            allowed: false,
            decision,
            approvalId: task.id,
            error:
              decision === "deny"
                ? "Jerred said no. Don't try this another way."
                : "Nobody answered in time.",
          };
        }
        return { allowed: true, decision, approvalId: task.id };
      } finally {
        approvals.markResolved(task.id);
      }
    } catch (error) {
      return { allowed: false, error: describeError(error) };
    }
  }

  private use(ctx: AskContext, item: ActionItem): Promise<Permission | null> {
    return this.vault.usePermission({
      chatId: ctx.sessionId,
      scopeKey: item.scopeKey,
      fingerprint: item.fingerprint,
      onceOnly: item.onceOnly,
    });
  }

  /**
   * Allows one action. `buildItem` runs again after the person answers, so an
   * action whose files changed in the meantime no longer matches.
   */
  async authorize(
    ctx: AskContext,
    options: {
      readonly buildItem: () => Promise<ActionItem>;
      /** Heartbeat runs can't use an approval given for something else. */
      readonly isAutonomous: boolean;
    },
  ): Promise<AskOutcome> {
    try {
      const item = await options.buildItem();
      const earlier = options.isAutonomous ? null : await this.use(ctx, item);
      if (earlier !== null) {
        return {
          allowed: true,
          decision: decisionFor(earlier),
          approvalId: earlier.id,
        };
      }
      const asked = await this.askForTask(ctx, item.label, [item]);
      if (!asked.allowed) return asked;
      const granted = await this.use(ctx, await options.buildItem());
      return granted === null
        ? {
            allowed: false,
            approvalId: asked.approvalId,
            error:
              "What was approved changed before it ran, so it was stopped.",
          }
        : asked;
    } catch (error) {
      return { allowed: false, error: describeError(error) };
    }
  }
}
