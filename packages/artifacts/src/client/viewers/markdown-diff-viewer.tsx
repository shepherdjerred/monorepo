import { Tabs } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type {
  VersionSummary,
  VersionView,
} from "@shepherdjerred/artifacts/procedures";
import { useVersion } from "#client/data/queries.ts";
import { groupHunks } from "#client/lib/doc-diff-hunks.ts";
import {
  diffLines,
  type DiffLine,
  type InlineSegment,
} from "#client/lib/doc-diff.ts";
import {
  buildSections,
  buildSplitRows,
  buildUnifiedRows,
  fetchMarkdownDocument,
  type DiffSection,
} from "./markdown-diff-rows.ts";
import { contentFileUrl } from "./types.ts";

export type MarkdownDiffViewerProps = {
  readonly title: string;
  readonly versions: readonly VersionSummary[];
  readonly shown: VersionSummary;
  readonly currentVersion: VersionView;
  readonly initialBaseNumber?: number | undefined;
  readonly onClose: () => void;
};

type DiffMode = "unified" | "split";

const DIFF_MODE_OPTIONS: readonly { value: DiffMode; label: string }[] = [
  { value: "unified", label: "Unified" },
  { value: "split", label: "Split" },
];

const CONTEXT_LINES = 3;
const NBSP = "\u{00A0}";

function defaultBaseNumber(
  versions: readonly VersionSummary[],
  shownNumber: number,
  initialBaseNumber: number | undefined,
): number {
  if (
    initialBaseNumber !== undefined &&
    initialBaseNumber !== shownNumber &&
    versions.some((candidate) => candidate.number === initialBaseNumber)
  ) {
    return initialBaseNumber;
  }

  let bestLower: number | null = null;
  for (const candidate of versions) {
    if (
      candidate.number < shownNumber &&
      (bestLower === null || candidate.number > bestLower)
    ) {
      bestLower = candidate.number;
    }
  }
  if (bestLower !== null) return bestLower;

  const other = versions.find((candidate) => candidate.number !== shownNumber);
  return other?.number ?? shownNumber;
}

function useMarkdownText(documentUrl: string | null) {
  const query = useQuery<QueryOutcome<string>>({
    queryKey: ["markdown", documentUrl],
    queryFn:
      documentUrl === null
        ? skipToken
        : ({ signal }) => fetchMarkdownDocument(documentUrl, signal),
  });
  return Loaded.fromQueryOutcome(query);
}

function renderLineContent(
  text: string,
  segments: readonly InlineSegment[] | null,
): React.ReactNode {
  if (segments === null) return text === "" ? NBSP : text;
  if (segments.length === 0) return NBSP;
  let offset = 0;
  return segments.map((segment) => {
    const start = offset;
    offset += segment.text.length;
    const key = `${segment.kind}:${String(start)}:${String(offset)}`;
    if (segment.kind === "remove") return <del key={key}>{segment.text}</del>;
    if (segment.kind === "add") return <ins key={key}>{segment.text}</ins>;
    return <span key={key}>{segment.text}</span>;
  });
}

function lineSign(kind: DiffLine["kind"]): string {
  if (kind === "add") return "+";
  if (kind === "remove") return "-";
  return " ";
}

function GapRow({
  sectionId,
  count,
  onExpandGap,
}: {
  readonly sectionId: number;
  readonly count: number;
  readonly onExpandGap: (id: number) => void;
}): React.JSX.Element {
  return (
    <tr className="ar-diff-gap">
      <td colSpan={4}>
        <button
          type="button"
          className="ar-diff-expand"
          onClick={() => {
            onExpandGap(sectionId);
          }}
        >
          Show {count} unchanged {count === 1 ? "line" : "lines"}
        </button>
      </td>
    </tr>
  );
}

type DiffTableProps = {
  readonly sections: readonly DiffSection[];
  readonly expandedGaps: ReadonlySet<number>;
  readonly onExpandGap: (id: number) => void;
};

function DiffTableBody({
  sections,
  expandedGaps,
  onExpandGap,
  renderLines,
}: DiffTableProps & {
  readonly renderLines: (
    sectionId: number,
    lines: readonly DiffLine[],
  ) => React.ReactNode;
}): React.JSX.Element {
  return (
    <tbody>
      {sections.map((section) => {
        if (section.kind === "gap" && !expandedGaps.has(section.id)) {
          return (
            <GapRow
              key={`gap-${String(section.id)}`}
              sectionId={section.id}
              count={section.lines.length}
              onExpandGap={onExpandGap}
            />
          );
        }
        const lines =
          section.kind === "hunk" ? section.hunk.lines : section.lines;
        return renderLines(section.id, lines);
      })}
    </tbody>
  );
}

function UnifiedTable(props: DiffTableProps): React.JSX.Element {
  return (
    <table className="ar-diff-table ar-diff-unified">
      <colgroup>
        <col className="ar-diff-col-num" />
        <col className="ar-diff-col-num" />
        <col className="ar-diff-col-sign" />
        <col />
      </colgroup>
      <DiffTableBody
        {...props}
        renderLines={(sectionId, lines) =>
          buildUnifiedRows(lines).map((row, idx) => (
            <tr
              key={`${String(sectionId)}-${String(idx)}`}
              className={`ar-diff-row ar-diff-${row.line.kind}`}
            >
              <td className="ar-diff-num">{row.line.oldLine ?? ""}</td>
              <td className="ar-diff-num">{row.line.newLine ?? ""}</td>
              <td className="ar-diff-sign" aria-hidden="true">
                {lineSign(row.line.kind)}
              </td>
              <td className="ar-diff-code">
                {renderLineContent(row.line.text, row.segments)}
              </td>
            </tr>
          ))
        }
      />
    </table>
  );
}

function SplitCell({
  line,
  lineNumber,
  segments,
}: {
  readonly line: DiffLine | null;
  readonly lineNumber: number | null;
  readonly segments: readonly InlineSegment[] | null;
}): React.JSX.Element {
  const tone = line === null ? "ar-diff-empty" : `ar-diff-${line.kind}`;
  return (
    <>
      <td className={`ar-diff-num ${tone}`}>{lineNumber ?? ""}</td>
      <td className={`ar-diff-code ${tone}`}>
        {line === null ? NBSP : renderLineContent(line.text, segments)}
      </td>
    </>
  );
}

function SplitTable(props: DiffTableProps): React.JSX.Element {
  return (
    <table className="ar-diff-table ar-diff-split">
      <colgroup>
        <col className="ar-diff-col-num" />
        <col />
        <col className="ar-diff-col-num" />
        <col />
      </colgroup>
      <DiffTableBody
        {...props}
        renderLines={(sectionId, lines) =>
          buildSplitRows(lines).map((row, idx) => (
            <tr
              key={`${String(sectionId)}-${String(idx)}`}
              className="ar-diff-row"
            >
              <SplitCell
                line={row.left}
                lineNumber={row.left?.oldLine ?? null}
                segments={row.leftSegments}
              />
              <SplitCell
                line={row.right}
                lineNumber={row.right?.newLine ?? null}
                segments={row.rightSegments}
              />
            </tr>
          ))
        }
      />
    </table>
  );
}

export function MarkdownDiffViewer({
  title,
  versions,
  shown,
  currentVersion,
  initialBaseNumber,
  onClose,
}: MarkdownDiffViewerProps): React.JSX.Element {
  const [mode, setMode] = useState<DiffMode>("unified");
  const [selectedBase, setSelectedBase] = useState<number>(() =>
    defaultBaseNumber(versions, shown.number, initialBaseNumber),
  );
  const [expandedGaps, setExpandedGaps] = useState<ReadonlySet<number>>(
    () => new Set(),
  );

  const baseNumber = versions.some((v) => v.number === selectedBase)
    ? selectedBase
    : defaultBaseNumber(versions, shown.number, initialBaseNumber);

  const baseSummary = versions.find((v) => v.number === baseNumber);
  const baseVersionQuery = useVersion(baseSummary?.id);

  const baseUrl =
    baseVersionQuery.data === undefined
      ? null
      : contentFileUrl(baseVersionQuery.data, baseVersionQuery.data.entryPath);
  const currentUrl = contentFileUrl(currentVersion, currentVersion.entryPath);

  const baseMarkdown = useMarkdownText(baseUrl);
  const currentMarkdown = useMarkdownText(currentUrl);

  const beforeText = Loaded.getOrElse(baseMarkdown, null);
  const afterText = Loaded.getOrElse(currentMarkdown, null);

  const diff = useMemo(() => {
    if (beforeText === null || afterText === null) return null;
    const allLines = diffLines(beforeText, afterText);
    const hunks = groupHunks(allLines, CONTEXT_LINES);
    const sections = buildSections(allLines, hunks);
    let added = 0;
    let removed = 0;
    for (const line of allLines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "remove") removed += 1;
    }
    return { hunks, sections, added, removed };
  }, [beforeText, afterText]);

  const expandGap = (id: number): void => {
    setExpandedGaps((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  let body: React.JSX.Element;
  if (baseVersionQuery.isError) {
    body = (
      <p className="ar-note" role="alert">
        {baseVersionQuery.error.message}
      </p>
    );
  } else if (baseMarkdown.status === "error") {
    body = (
      <p className="ar-note" role="alert">
        {Loaded.messageOf(baseMarkdown.errors[0].error)}
      </p>
    );
  } else if (currentMarkdown.status === "error") {
    body = (
      <p className="ar-note" role="alert">
        {Loaded.messageOf(currentMarkdown.errors[0].error)}
      </p>
    );
  } else if (
    diff === null ||
    baseVersionQuery.isPending ||
    baseMarkdown.status === "loading" ||
    currentMarkdown.status === "loading"
  ) {
    body = (
      <p className="ar-note" role="status">
        Loading diff…
      </p>
    );
  } else if (diff.hunks.length === 0) {
    body = (
      <p className="ar-note" role="status">
        No differences between v{baseNumber} and v{shown.number}.
      </p>
    );
  } else if (mode === "unified") {
    body = (
      <UnifiedTable
        sections={diff.sections}
        expandedGaps={expandedGaps}
        onExpandGap={expandGap}
      />
    );
  } else {
    body = (
      <SplitTable
        sections={diff.sections}
        expandedGaps={expandedGaps}
        onExpandGap={expandGap}
      />
    );
  }

  return (
    <section
      className="ar-diff"
      aria-label={`Diff for ${title}`}
      data-testid="markdown-diff"
    >
      <header className="ar-diff-bar">
        <div className="ar-diff-versions">
          <label className="ar-diff-select">
            <span className="ui-sr-only">Base version</span>
            <select
              value={baseNumber}
              onChange={(event) => {
                setSelectedBase(Number(event.target.value));
                setExpandedGaps(new Set());
              }}
            >
              {versions.map((candidate) => (
                <option key={candidate.id} value={candidate.number}>
                  v{candidate.number}
                </option>
              ))}
            </select>
          </label>
          <span className="ar-diff-arrow" aria-hidden="true">
            →
          </span>
          <span className="ar-diff-target">v{shown.number}</span>
        </div>

        {diff === null ? null : (
          <div className="ar-diff-stats" aria-label="Diff summary">
            <span className="ar-diff-stat-add">+{diff.added}</span>
            <span className="ar-diff-stat-remove">-{diff.removed}</span>
          </div>
        )}

        <div className="ar-diff-controls">
          <Tabs
            label="Diff layout"
            value={mode}
            onChange={setMode}
            options={DIFF_MODE_OPTIONS}
          />
          <button
            type="button"
            className="ar-diff-exit"
            onClick={onClose}
            data-testid="diff-exit"
          >
            Exit diff
          </button>
        </div>
      </header>
      <div className="ar-diff-scroll">{body}</div>
    </section>
  );
}
