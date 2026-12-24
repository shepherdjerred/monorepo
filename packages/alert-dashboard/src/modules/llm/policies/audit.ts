/** Turns one audit entry into words. A diff holds whole rows, not only changes. */
import { z } from "zod";

import type { AuditEntry } from "#modules/llm/reports/schema.ts";

const RowSchema = z.record(z.string(), z.unknown());
type Row = z.infer<typeof RowSchema>;
const DiffSchema = z.object({
  before: RowSchema.nullable(),
  after: RowSchema.nullable(),
});

const RESOURCES: Readonly<Record<string, string>> = {
  virtual_key: "key",
  budget: "budget",
  shared_budget: "shared budget",
  alias: "alias",
  kill_switch: "kill switch",
  provider_priority: "provider priority",
};
const ACTIONS: Readonly<Record<string, string>> = {
  create: "Created",
  update: "Changed",
  delete: "Deleted",
  rotate: "Rotated",
};
/** Bookkeeping that every row has and no reader needs. */
const HIDDEN: ReadonlySet<string> = new Set([
  "id",
  "created_at",
  "updated_at",
  "deleted_at",
  "rotated_at",
]);

function sentence(text: string): string {
  return text.replaceAll("_", " ");
}

export function valueText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.length === 0
      ? "none"
      : value.map((entry) => valueText(entry)).join(", ");
  }
  const target = z
    .strictObject({ provider: z.string(), model: z.string() })
    .safeParse(value);
  return target.success
    ? `${target.data.provider}/${target.data.model}`
    : JSON.stringify(value);
}

type AuditField = {
  readonly label: string;
  readonly before: string | null;
  readonly after: string | null;
};

function fieldsOf(before: Row | null, after: Row | null): AuditField[] {
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  return [...names]
    .filter((name) => !HIDDEN.has(name))
    .map((name) => ({
      label: sentence(name),
      before: before === null ? null : valueText(before[name]),
      after: after === null ? null : valueText(after[name]),
    }));
}

function resourceName(
  entry: AuditEntry,
  row: Row,
  keyName: (id: string) => string,
): string {
  const text = (field: string): string | null => {
    const value = row[field];
    return typeof value === "string" ? value : null;
  };
  switch (entry.resource_type) {
    case "virtual_key":
      return text("name") ?? keyName(entry.resource_id);
    case "budget": {
      const key = text("virtual_key_id");
      return [
        text("period"),
        key === null ? entry.resource_id : `for ${keyName(key)}`,
      ]
        .filter((part) => part !== null)
        .join(" ");
    }
    case "shared_budget":
      return [text("period"), `for ${text("provider") ?? "all providers"}`]
        .filter((part) => part !== null)
        .join(" ");
    case "kill_switch": {
      const target = text("target");
      if (text("scope") === "global") return "for all API traffic";
      return target === null ? entry.resource_id : `for ${keyName(target)}`;
    }
    default:
      return entry.resource_id;
  }
}

export type AuditLine = {
  readonly action: string;
  readonly resource: string;
  readonly name: string;
  /** Only what changed, for an update; every value, for a create or delete. */
  readonly fields: readonly AuditField[];
  readonly changed: boolean;
};

export function auditLine(
  entry: AuditEntry,
  keyName: (id: string) => string,
): AuditLine {
  const parsed = DiffSchema.safeParse(entry.diff);
  const { before, after } = parsed.success
    ? parsed.data
    : { before: null, after: null };
  const whole = entry.action === "create" || entry.action === "delete";
  const all = whole
    ? fieldsOf(null, after ?? before)
    : fieldsOf(before, after).filter((field) => field.before !== field.after);
  return {
    action: ACTIONS[entry.action] ?? sentence(entry.action),
    resource: RESOURCES[entry.resource_type] ?? sentence(entry.resource_type),
    name: resourceName(entry, after ?? before ?? {}, keyName),
    fields: all,
    changed: !whole,
  };
}

/** The gateway stores the name that a caller claimed, without a check. */
export function actorText(actor: string): string {
  if (actor === "admin") return "an admin token";
  return actor === "unattributed"
    ? "unknown (not recorded)"
    : `${actor} (claimed)`;
}
