import type { Database } from "bun:sqlite";
import type {
  ActionItem,
  FillItem,
  Permission,
  PermissionDuration,
  TaskChoice,
  UsePermissionInput,
} from "@shepherdjerred/iris-protocol/permissions";
import {
  ActionItemSchema,
  FillItemSchema,
  PermissionDurationSchema,
  PermissionSchema,
  TaskStatusSchema,
} from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";
import { generateOpaqueId } from "./crypto.ts";
import { areEquivalentDomains } from "./domain.ts";
import type { AuditFn } from "./store-auth.ts";
import type { ThrowErrorFn } from "./store-requests.ts";
import type { VaultItemKind } from "./types.ts";

const TASK_TTL_MS = 10 * 60 * 1000;
/** Long enough to reach checkout after signing in. */
const SINGLE_USE_TTL_MS = 2 * 60 * 60 * 1000;
const LONG_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PENDING_PER_CHAT = 3;

const StoredItemSchema = z.discriminatedUnion("type", [
  ActionItemSchema,
  FillItemSchema.extend({ domain: z.string() }),
]);
export type StoredItem = z.infer<typeof StoredItemSchema>;

const TaskRowSchema = z.object({
  id: z.string(),
  chat_id: z.string(),
  title: z.string(),
  items_json: z.string(),
  status: TaskStatusSchema,
  duration: PermissionDurationSchema.nullable(),
  created_at: z.string(),
  expires_at: z.string(),
  resolved_at: z.string().nullable(),
});

export type StoredTask = {
  readonly id: string;
  readonly chatId: string;
  readonly title: string;
  readonly items: readonly StoredItem[];
  readonly status: z.infer<typeof TaskStatusSchema>;
  readonly duration: PermissionDuration | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly resolvedAt: string | null;
};

function toTask(raw: unknown): StoredTask {
  const row = TaskRowSchema.parse(raw);
  return {
    id: row.id,
    chatId: row.chat_id,
    title: row.title,
    items: z.array(StoredItemSchema).parse(JSON.parse(row.items_json)),
    status: row.status,
    duration: row.duration,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    resolvedAt: row.resolved_at,
  };
}

const PermissionRowSchema = z.object({
  id: z.string(),
  kind: PermissionSchema.shape.kind,
  label: z.string(),
  scope_key: z.string(),
  chat_id: z.string().nullable(),
  item_id: z.string().nullable(),
  identity_item_id: z.string().nullable(),
  single_use: z.number(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
});
type PermissionRow = z.infer<typeof PermissionRowSchema>;

function toPermission(row: PermissionRow): Permission {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    chatId: row.chat_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
  };
}

/** Cards and addresses are always asked for; only a login can be remembered. */
export function isOnceOnly(item: ActionItem | FillItem): boolean {
  return item.type === "action" ? item.onceOnly : item.kind !== "login";
}

function expiryFor(duration: PermissionDuration, now: Date): string | null {
  if (duration === "always") return null;
  const ttl = duration === "once" ? SINGLE_USE_TTL_MS : LONG_TTL_MS;
  return new Date(now.getTime() + ttl).toISOString();
}

/** What a permission is for, or null when a fill has nothing chosen for it. */
function describeTarget(
  item: StoredItem,
  once: boolean,
  fill: TaskChoice["fills"][string] | undefined,
): {
  readonly label: string;
  readonly scopeKey: string;
  readonly fingerprint: string | null;
  readonly itemId: string | null;
  readonly identityItemId: string | null;
} | null {
  if (item.type === "action") {
    return {
      label: once ? item.label : item.scopeLabel,
      scopeKey: item.scopeKey,
      fingerprint: once ? item.fingerprint : null,
      itemId: null,
      identityItemId: null,
    };
  }
  if (fill === undefined) return null;
  return {
    label: item.domain,
    scopeKey: item.domain,
    fingerprint: null,
    itemId: fill.itemId,
    identityItemId: item.includeIdentity ? fill.identityItemId : null,
  };
}

/** Task requests, and the permissions that approving them creates. */
export class VaultPermissionStore {
  private readonly db: Database;
  private readonly audit: AuditFn;
  private readonly fail: ThrowErrorFn;
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(db: Database, audit: AuditFn, fail: ThrowErrorFn) {
    this.db = db;
    this.audit = audit;
    this.fail = fail;
  }

  private expireStale(): void {
    const now = new Date().toISOString();
    this.db
      .query(
        "UPDATE permission_tasks SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND expires_at <= ?",
      )
      .run(now, now);
    this.db.query("DELETE FROM permissions WHERE expires_at <= ?").run(now);
  }

  createTask(input: {
    readonly chatId: string;
    readonly title: string;
    readonly items: readonly StoredItem[];
  }): StoredTask {
    const waiting = this.listPendingTasks().filter(
      (task) => task.chatId === input.chatId,
    ).length;
    if (waiting >= MAX_PENDING_PER_CHAT) {
      this.fail(
        429,
        `This chat already has ${String(waiting)} approvals waiting`,
      );
    }
    const id = generateOpaqueId("task", 12);
    const now = Date.now();
    this.db
      .query(
        "INSERT INTO permission_tasks (id, chat_id, title, items_json, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
      )
      .run(
        id,
        input.chatId,
        input.title,
        JSON.stringify(input.items),
        new Date(now).toISOString(),
        new Date(now + TASK_TTL_MS).toISOString(),
      );
    return this.requireTask(id);
  }

  getTask(id: string): StoredTask | null {
    this.expireStale();
    const raw = this.db
      .query("SELECT * FROM permission_tasks WHERE id = ?")
      .get(id);
    return raw === null ? null : toTask(raw);
  }

  requireTask(id: string): StoredTask {
    return this.getTask(id) ?? this.fail(404, "Approval request not found");
  }

  requirePendingTask(id: string): StoredTask {
    const task = this.requireTask(id);
    if (task.status !== "pending") {
      this.fail(409, `This request is already ${task.status}`);
    }
    return task;
  }

  listPendingTasks(): StoredTask[] {
    this.expireStale();
    return this.db
      .query(
        "SELECT * FROM permission_tasks WHERE status = 'pending' ORDER BY created_at",
      )
      .all()
      .map((raw) => toTask(raw));
  }

  /** Call only after the passkey for exactly this choice has been checked. */
  approveTask(id: string, choice: TaskChoice): StoredTask {
    const task = this.requirePendingTask(id);
    this.db.transaction(() => {
      for (const [index, item] of task.items.entries()) {
        this.grant(task, item, choice, choice.fills[String(index)]);
      }
      this.resolve(id, "approved", choice.duration);
    })();
    this.audit({
      action: "task_approved",
      detail: `task=${id} items=${String(task.items.length)} duration=${choice.duration}`,
    });
    return this.finish(id);
  }

  denyTask(id: string): StoredTask {
    const task = this.requireTask(id);
    if (task.status !== "pending") return task;
    this.resolve(id, "denied", null);
    this.audit({ action: "task_denied", detail: `task=${id}` });
    return this.finish(id);
  }

  private resolve(
    id: string,
    status: "approved" | "denied",
    duration: PermissionDuration | null,
  ): void {
    this.db
      .query(
        "UPDATE permission_tasks SET status = ?, duration = ?, resolved_at = ? WHERE id = ?",
      )
      .run(status, duration, new Date().toISOString(), id);
  }

  private finish(id: string): StoredTask {
    for (const wake of this.waiters.get(id) ?? []) wake();
    this.waiters.delete(id);
    return this.requireTask(id);
  }

  private grant(
    task: StoredTask,
    item: StoredItem,
    choice: TaskChoice,
    fill: TaskChoice["fills"][string] | undefined,
  ): void {
    const once = choice.duration === "once" || isOnceOnly(item);
    const target = describeTarget(item, once, fill);
    if (target === null) this.fail(400, "Choose what to fill in on each site");
    const chatId = once || choice.duration === "chat" ? task.chatId : null;
    if (!once) {
      // Approving the same thing again renews it instead of listing it twice.
      this.db
        .query(
          "DELETE FROM permissions WHERE single_use = 0 AND kind = ? AND scope_key = ? AND chat_id IS ? AND item_id IS ?",
        )
        .run(item.kind, target.scopeKey, chatId, target.itemId);
    }
    const now = new Date();
    this.db
      .query(
        `INSERT INTO permissions (
          id, task_id, kind, label, scope_key, chat_id, fingerprint, item_id,
          identity_item_id, single_use, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        generateOpaqueId("perm", 12),
        task.id,
        item.kind,
        target.label,
        target.scopeKey,
        chatId,
        target.fingerprint,
        target.itemId,
        target.identityItemId,
        once ? 1 : 0,
        now.toISOString(),
        expiryFor(once ? "once" : choice.duration, now),
      );
  }

  private spend(row: PermissionRow): void {
    if (row.single_use === 1) {
      this.db.query("DELETE FROM permissions WHERE id = ?").run(row.id);
    } else {
      this.db
        .query("UPDATE permissions SET last_used_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
    }
  }

  /** Finds a permission for one action and uses it up if it was for once. */
  useForAction(input: UsePermissionInput): Permission | null {
    this.expireStale();
    // A lasting permission first, so that one for once isn't wasted.
    const raw = this.db
      .query(
        `SELECT * FROM permissions
         WHERE item_id IS NULL AND scope_key = ? AND (chat_id IS NULL OR chat_id = ?)
           AND ((single_use = 0 AND ? = 0) OR (single_use = 1 AND fingerprint = ?))
         ORDER BY single_use LIMIT 1`,
      )
      .get(
        input.scopeKey,
        input.chatId,
        input.onceOnly ? 1 : 0,
        input.fingerprint,
      );
    if (raw === null) return null;
    const row = PermissionRowSchema.parse(raw);
    this.spend(row);
    this.audit({
      action: "permission_used",
      detail: `permission=${row.id} scope=${input.scopeKey}`,
    });
    return toPermission(row);
  }

  /** The same for a saved login, card or address on a site. */
  useForFill(input: {
    readonly chatId: string | undefined;
    readonly kind: VaultItemKind;
    readonly domain: string;
  }): {
    readonly itemId: string;
    readonly identityItemId: string | null;
  } | null {
    this.expireStale();
    const row = this.db
      .query(
        `SELECT * FROM permissions
         WHERE item_id IS NOT NULL AND kind = ? AND (chat_id IS NULL OR chat_id = ?)
         ORDER BY single_use`,
      )
      .all(input.kind, input.chatId ?? null)
      .map((raw) => PermissionRowSchema.parse(raw))
      .find((entry) => areEquivalentDomains(entry.scope_key, input.domain));
    if (row?.item_id === undefined || row.item_id === null) return null;
    this.spend(row);
    return { itemId: row.item_id, identityItemId: row.identity_item_id };
  }

  /** What lasts. A permission for once is not something to manage. */
  listPermissions(): Permission[] {
    this.expireStale();
    return this.db
      .query(
        "SELECT * FROM permissions WHERE single_use = 0 ORDER BY created_at DESC",
      )
      .all()
      .map((raw) => toPermission(PermissionRowSchema.parse(raw)));
  }

  revokePermission(id: string): void {
    this.db.query("DELETE FROM permissions WHERE id = ?").run(id);
    this.audit({ action: "permission_revoked", detail: `permission=${id}` });
  }

  async waitForTask(id: string, timeoutMs: number): Promise<StoredTask> {
    const current = this.requireTask(id);
    if (current.status !== "pending") return current;
    await new Promise<void>((resolve) => {
      const waiters = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, waiters);
      const wake = () => {
        clearTimeout(timer);
        waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, timeoutMs);
      waiters.add(wake);
    });
    return this.requireTask(id);
  }
}
