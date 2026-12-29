import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";

export type UiRenderContext = {
  readonly widgetScopeId: string;
  readonly renderNode: (
    node: UiNode | string,
    index: number,
  ) => React.ReactNode;
  readonly dispatchEvent: (
    nodeId: string,
    eventName: string,
    args: readonly unknown[],
  ) => void;
};

export function toDisplayString(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return "";
}

export function propString(
  props: Record<string, unknown>,
  key: string,
  fallback = "",
): string {
  const text = toDisplayString(props[key]);
  return text === "" ? fallback : text;
}

export function propNumber(
  props: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const val = props[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function propOptionalNumber(
  props: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = props[key];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function propBoolean(
  props: Record<string, unknown>,
  key: string,
  fallback = false,
): boolean {
  const val = props[key];
  return typeof val === "boolean" ? val : fallback;
}

export function toPlainRecord(val: unknown): Record<string, unknown> | null {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return null;
  }
  const record: Record<string, unknown> = {};
  for (const [entryKey, entryVal] of Object.entries(val)) {
    record[entryKey] = entryVal;
  }
  return record;
}

export function propRecordArray(
  props: Record<string, unknown>,
  key: string,
): readonly Record<string, unknown>[] {
  const val = props[key];
  if (!Array.isArray(val)) return [];
  const items: Record<string, unknown>[] = [];
  for (const entry of val) {
    const rec = toPlainRecord(entry);
    if (rec !== null) items.push(rec);
  }
  return items;
}

export function propStringArray(
  props: Record<string, unknown>,
  key: string,
): readonly string[] {
  const val = props[key];
  if (!Array.isArray(val)) return [];
  return val.map((item) => toDisplayString(item));
}

export function renderChildren(
  node: UiNode,
  ctx: UiRenderContext,
): React.ReactNode {
  if (node.children === undefined || node.children.length === 0) return null;
  return node.children.map((child, idx) => ctx.renderNode(child, idx));
}
