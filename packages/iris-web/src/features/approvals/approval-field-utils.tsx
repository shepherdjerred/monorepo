import type { Permission } from "@shepherdjerred/iris-protocol/permissions";
import {
  ChevronDown,
  ChevronUp,
  ClipboardList,
  CreditCard,
  FileText,
  Gamepad2,
  Globe,
  Home,
  KeyRound,
  Mail,
  MapPin,
  MessageCircle,
  MessageSquare,
  ShieldAlert,
} from "lucide-react";
import { useState } from "react";

const COMPACT_LINE_LIMIT = 4;
const COMPACT_CHAR_LIMIT = 220;

export type DetailRecord = Readonly<Record<string, unknown>>;

export function readString(
  record: DetailRecord,
  key: string,
  fallback = "",
): string {
  const val = record[key];
  return typeof val === "string" ? val : fallback;
}

export function readNumber(record: DetailRecord, key: string): number {
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

export function readStringList(
  record: DetailRecord,
  key: string,
): readonly string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === "string" && item !== "") out.push(item);
  }
  return out;
}

function matchFlagToken(
  token: string,
  nextToken: string | undefined,
  flags: readonly string[],
): string {
  for (const flag of flags) {
    if (
      token === flag &&
      nextToken !== undefined &&
      !nextToken.startsWith("-")
    ) {
      return nextToken;
    }
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return "";
}

export function extractFlagValue(
  args: readonly string[],
  flags: readonly string[],
): string {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) continue;
    const matched = matchFlagToken(token, args[i + 1], flags);
    if (matched !== "") return matched;
  }
  return "";
}

export function humanizeFieldKey(key: string): string {
  const spaced = key
    .replaceAll("_", " ")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .trim();
  if (spaced.length === 0) return key;
  return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`;
}

function formatPrimitiveArray(items: readonly unknown[]): string | null {
  const parts: string[] = [];
  for (const entry of items) {
    if (typeof entry === "string" || typeof entry === "number") {
      parts.push(String(entry));
    }
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

export function formatPrimitiveValue(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return formatPrimitiveArray(value);
  return null;
}

export type KvRow = { readonly label: string; readonly value: string };

export function collectKvRows(
  details: DetailRecord,
  skipKeys: ReadonlySet<string>,
): readonly KvRow[] {
  const rows: KvRow[] = [];
  for (const [key, value] of Object.entries(details)) {
    if (skipKeys.has(key)) continue;
    const formatted = formatPrimitiveValue(value);
    if (formatted !== null) {
      rows.push({ label: humanizeFieldKey(key), value: formatted });
    }
  }
  return rows;
}

export function ApprovalKvList({ rows }: { readonly rows: readonly KvRow[] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="iris-approval-kv">
      {rows.map((row) => (
        <div key={row.label} className="iris-approval-kv-row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function computeClippedPreview(
  text: string,
  compact: boolean,
): { readonly clipped: boolean; readonly shortText: string } {
  if (!compact) return { clipped: false, shortText: text };
  const lines = text.split("\n");
  const overLimit =
    lines.length > COMPACT_LINE_LIMIT || text.length > COMPACT_CHAR_LIMIT;
  if (!overLimit) return { clipped: false, shortText: text };
  const excerpt = lines
    .slice(0, COMPACT_LINE_LIMIT)
    .join("\n")
    .slice(0, COMPACT_CHAR_LIMIT)
    .trimEnd();
  return { clipped: true, shortText: `${excerpt}…` };
}

function PreviewToggleButton({
  expanded,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="iris-quiet-btn iris-approval-expand-btn"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded ? (
        <>
          <ChevronUp size={12} aria-hidden="true" />
          Show less
        </>
      ) : (
        <>
          <ChevronDown size={12} aria-hidden="true" />
          More details
        </>
      )}
    </button>
  );
}

export function ExpandablePreview({
  text,
  truncated = false,
  compact = false,
  variant = "pre",
}: {
  readonly text: string;
  readonly truncated?: boolean;
  readonly compact?: boolean;
  readonly variant?: "pre" | "quote" | "bubble";
}) {
  const [expanded, setExpanded] = useState(false);
  if (text.trim() === "") return null;

  const { clipped, shortText } = computeClippedPreview(text, compact);
  const shown = clipped && !expanded ? shortText : text;
  const showTruncated = truncated && (!clipped || expanded);
  const isCompactBox = compact && !expanded;

  return (
    <div className="iris-approval-preview-wrap">
      {variant === "pre" ? (
        <pre
          className="iris-tool-pre iris-approval-pre"
          data-compact={isCompactBox ? "true" : "false"}
        >
          {shown}
          {showTruncated ? "\n… (preview truncated)" : ""}
        </pre>
      ) : (
        <blockquote className="iris-approval-msg-body">
          {shown}
          {showTruncated ? (
            <span className="iris-approval-scope"> (preview truncated)</span>
          ) : null}
        </blockquote>
      )}
      {clipped ? (
        <PreviewToggleButton
          expanded={expanded}
          onToggle={() => {
            setExpanded((prev) => !prev);
          }}
        />
      ) : null}
    </div>
  );
}

export function ApprovalKindIcon({
  kind,
  size = 14,
}: {
  readonly kind: Permission["kind"];
  readonly size?: number;
}) {
  if (kind === "card") return <CreditCard size={size} aria-hidden="true" />;
  if (kind === "identity") return <MapPin size={size} aria-hidden="true" />;
  if (kind === "login" || kind === "credential_exec") {
    return <KeyRound size={size} aria-hidden="true" />;
  }
  if (kind === "mc_command") return <Gamepad2 size={size} aria-hidden="true" />;
  if (kind === "discord_write" || kind === "forum_write") {
    return <MessageSquare size={size} aria-hidden="true" />;
  }
  if (kind === "send_imessage") {
    return <MessageCircle size={size} aria-hidden="true" />;
  }
  if (kind === "send_email") return <Mail size={size} aria-hidden="true" />;
  if (kind === "obsidian_write") {
    return <FileText size={size} aria-hidden="true" />;
  }
  if (kind === "tracker_write") {
    return <ClipboardList size={size} aria-hidden="true" />;
  }
  if (kind === "site_access") return <Globe size={size} aria-hidden="true" />;
  if (kind === "ha_call") return <Home size={size} aria-hidden="true" />;
  return <ShieldAlert size={size} aria-hidden="true" />;
}
