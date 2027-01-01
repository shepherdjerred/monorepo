import type {
  Permission,
  PermissionDuration,
} from "@shepherdjerred/iris-protocol/permissions";
import {
  ActionItemSchema,
  FillItemSchema,
  PermissionDurationSchema,
  PermissionSchema,
  TaskStatusSchema,
} from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";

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

export function toTask(raw: unknown): StoredTask {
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

export const PermissionRowSchema = z.object({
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
export type PermissionRow = z.infer<typeof PermissionRowSchema>;

export function toPermission(row: PermissionRow): Permission {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    chatId: row.chat_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    singleUse: row.single_use === 1,
  };
}
