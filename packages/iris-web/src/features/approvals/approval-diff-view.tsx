import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

const DiffLineSchema = z.object({
  type: z.enum(["ctx", "add", "del"]),
  text: z.string(),
});

export type DiffLine = z.infer<typeof DiffLineSchema>;
export type DiffLineType = DiffLine["type"];

const COMPACT_DIFF_LIMIT = 8;

export function parseDiffLines(raw: unknown): readonly DiffLine[] {
  if (!Array.isArray(raw)) return [];
  const out: DiffLine[] = [];
  for (const item of raw) {
    const parsed = DiffLineSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function gutterChar(type: DiffLineType): string {
  if (type === "add") return "+";
  if (type === "del") return "-";
  return " ";
}

function lineClassName(type: DiffLineType): string {
  if (type === "add") return "iris-diff-line is-add";
  if (type === "del") return "iris-diff-line is-del";
  return "iris-diff-line is-ctx";
}

function countDiffChanges(lines: readonly DiffLine[]) {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "add") added += 1;
    else if (line.type === "del") removed += 1;
  }
  return { added, removed };
}

function DiffStats({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  return (
    <span className="iris-diff-stats">
      {added > 0 ? (
        <span className="iris-diff-stat-add">+{String(added)}</span>
      ) : null}
      {removed > 0 ? (
        <span className="iris-diff-stat-del">-{String(removed)}</span>
      ) : null}
      {added === 0 && removed === 0 ? <span>0</span> : null}
    </span>
  );
}

export function ApprovalDiffView({
  lines,
  truncated = false,
  compact = false,
}: {
  readonly lines: readonly DiffLine[];
  readonly truncated?: boolean;
  readonly compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (lines.length === 0) return null;

  const { added, removed } = countDiffChanges(lines);
  const canCollapse = compact && lines.length > COMPACT_DIFF_LIMIT;
  const visible =
    canCollapse && !expanded ? lines.slice(0, COMPACT_DIFF_LIMIT) : lines;

  return (
    <div
      className="iris-approval-diff"
      data-compact={compact && !expanded ? "true" : "false"}
    >
      <div className="iris-diff-header">
        <span className="iris-diff-title">Changes</span>
        <DiffStats added={added} removed={removed} />
      </div>
      <div className="iris-diff-body">
        {visible.map((line, index) => (
          <div
            key={`${String(index)}-${line.type}`}
            className={lineClassName(line.type)}
          >
            <span className="iris-diff-gutter" aria-hidden="true">
              {gutterChar(line.type)}
            </span>
            <span className="iris-diff-text">{line.text}</span>
          </div>
        ))}
      </div>
      {truncated ? (
        <div className="iris-diff-truncated">
          Diff truncated — showing initial changes.
        </div>
      ) : null}
      {canCollapse ? (
        <button
          type="button"
          className="iris-quiet-btn iris-approval-expand-btn iris-diff-toggle"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((prev) => !prev);
          }}
        >
          {expanded ? (
            <>
              <ChevronUp size={12} aria-hidden="true" />
              Collapse diff
            </>
          ) : (
            <>
              <ChevronDown size={12} aria-hidden="true" />
              Show full diff ({String(lines.length)} lines)
            </>
          )}
        </button>
      ) : null}
    </div>
  );
}
