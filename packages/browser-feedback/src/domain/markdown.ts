import { extractPinNotes } from "./annotations.ts";
import type { Annotation, PageContext, TraceBundle } from "./schemas.ts";
import { siteLabelForUrl } from "./site-routing.ts";

export type MarkdownIssueInput = {
  readonly comment: string;
  readonly annotations: readonly Annotation[];
  readonly trace: TraceBundle;
  readonly includePageContext: boolean;
  readonly includeConsole: boolean;
  readonly includeNetwork: boolean;
  readonly screenshotAttachment?: {
    readonly filename: string;
    readonly url: string;
  };
  readonly traceAttachment?: {
    readonly filename: string;
    readonly url: string;
  };
};

function escapeCell(value: string): string {
  return value
    .replaceAll("|", String.raw`\|`)
    .replaceAll(/\r?\n/gu, " ")
    .trim();
}

export function formatIssueTitle(rawTitle: string, pageUrl: string): string {
  const trimmed = rawTitle.trim();
  const label = siteLabelForUrl(pageUrl);
  if (trimmed.length === 0) {
    return `${label}: Browser feedback`;
  }
  const hasAreaPrefix = /^[A-Za-z0-9 .-]{2,40}:\s/u.test(trimmed);
  return hasAreaPrefix ? trimmed : `${label}: ${trimmed}`;
}

function renderPageContextSection(page: PageContext): string {
  const rows: [string, string][] = [
    ["URL", page.url],
    ["Title", page.title || "(untitled)"],
    [
      "Viewport",
      `${String(page.viewport.width)}×${String(page.viewport.height)} @ ${String(page.devicePixelRatio)}x (${page.colorScheme})`,
    ],
    ["Captured", page.capturedAt],
  ];
  if (page.clickedElement !== undefined) {
    rows.push(["Element", `\`${page.clickedElement.selector}\``]);
    const snippet = page.clickedElement.textSnippet;
    if (snippet !== undefined && snippet.length > 0) {
      rows.push(["Element text", snippet]);
    }
  }
  const tableLines = [
    "| Field | Value |",
    "| --- | --- |",
    ...rows.map(([field, value]) => `| ${field} | ${escapeCell(value)} |`),
  ];
  return `### Page context\n\n${tableLines.join("\n")}`;
}

function renderConsoleSummary(trace: TraceBundle): string {
  const entries = trace.console;
  const errors = entries.filter(
    (entry) =>
      entry.level === "error" ||
      entry.level === "exception" ||
      entry.level === "rejection",
  );
  const warnings = entries.filter((entry) => entry.level === "warn");
  const headline = `Console: ${String(entries.length)} entries (${String(errors.length)} errors, ${String(warnings.length)} warnings)`;
  const highlight = [...errors, ...warnings].slice(-10);
  if (highlight.length === 0) return headline;
  const rendered = highlight
    .map((entry) => `[${entry.level.toUpperCase()}] ${entry.message}`)
    .join("\n");
  return `${headline}\n\n\`\`\`text\n${rendered}\n\`\`\``;
}

function formatFailedStatus(
  statusCode: number | null,
  error: string | undefined,
): string {
  if (statusCode === null) return error ?? "ERR";
  return error === undefined
    ? String(statusCode)
    : `${String(statusCode)} ${error}`;
}

function renderNetworkSummary(trace: TraceBundle): string {
  const entries = trace.network;
  const failed = entries.filter((entry) => entry.failed);
  const headline = `Network: ${String(entries.length)} requests (${String(failed.length)} failed)`;
  if (failed.length === 0) return headline;
  const rows = failed.slice(-10).map((entry) => {
    const status = formatFailedStatus(entry.statusCode, entry.error);
    const duration =
      entry.durationMs === undefined
        ? ""
        : ` (${String(Math.round(entry.durationMs))}ms)`;
    const snippet =
      entry.responseSnippet === undefined
        ? ""
        : ` — ${entry.responseSnippet.slice(0, 140)}`;
    return `- \`${entry.method} ${status}\`${duration} ${entry.url}${snippet}`;
  });
  return `${headline}\n\n${rows.join("\n")}`;
}

export function formatIssueMarkdown(input: MarkdownIssueInput): string {
  const sections: string[] = [];

  const trimmedComment = input.comment.trim();
  if (trimmedComment.length > 0) {
    sections.push(trimmedComment);
  }

  const pins = extractPinNotes(input.annotations).filter(
    (pin) => pin.note.trim().length > 0,
  );
  if (pins.length > 0) {
    const lines = pins.map(
      (pin) => `${String(pin.number)}. ${pin.note.trim()}`,
    );
    sections.push(`### Annotation notes\n\n${lines.join("\n")}`);
  }

  if (input.screenshotAttachment !== undefined) {
    sections.push(
      `### Screenshot\n\n![Annotated screenshot](${input.screenshotAttachment.url})`,
    );
  }

  if (input.includePageContext) {
    sections.push(renderPageContextSection(input.trace.page));
  }

  const traceSummaryParts: string[] = [];
  if (input.includeConsole) {
    traceSummaryParts.push(renderConsoleSummary(input.trace));
  }
  if (input.includeNetwork) {
    traceSummaryParts.push(renderNetworkSummary(input.trace));
  }

  if (traceSummaryParts.length > 0 || input.traceAttachment !== undefined) {
    const header =
      input.traceAttachment === undefined
        ? "Diagnostics summary"
        : `Diagnostics summary ([${input.traceAttachment.filename}](${input.traceAttachment.url}))`;
    const body =
      traceSummaryParts.length > 0
        ? traceSummaryParts.join("\n\n")
        : "Full redacted diagnostics attached in `trace.json`.";
    sections.push(
      `<details>\n<summary>${header}</summary>\n\n${body}\n\n</details>`,
    );
  }

  return sections.join("\n\n");
}
