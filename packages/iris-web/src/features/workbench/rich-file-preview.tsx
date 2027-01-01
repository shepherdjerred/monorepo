import {
  HighlightedCode,
  inferCodeLanguageFromPath,
} from "@shepherdjerred/iris-ui/highlight";
import { MapBlock } from "@shepherdjerred/iris-ui/map";
import { SafeMarkdown } from "@shepherdjerred/iris-ui/markdown";
import { MermaidBlock } from "@shepherdjerred/iris-ui/mermaid";
import { ScratchCsvTable } from "#src/features/workbench/scratch-csv-table.tsx";

type RichFileKind =
  | "html"
  | "markdown"
  | "mermaid"
  | "geojson"
  | "csv"
  | "json"
  | "text";

const MAX_PRETTY_JSON_CHARS = 128_000;

export function prettyPrintJsonIfSmall(
  raw: string,
  truncated: boolean,
): string {
  if (truncated || raw.length > MAX_PRETTY_JSON_CHARS) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

function isRichPreviewKind(kind: RichFileKind): boolean {
  return (
    kind === "markdown" ||
    kind === "html" ||
    kind === "csv" ||
    kind === "mermaid" ||
    kind === "geojson"
  );
}

function resolveRichTabLabel(kind: RichFileKind, defaultLabel: string): string {
  if (kind === "csv") return "Table";
  if (kind === "geojson") return "Map";
  if (kind === "mermaid") return "Diagram";
  return defaultLabel;
}

export function RichPreviewModeTabs({
  kind,
  defaultLabel,
  ariaLabel,
  viewMode,
  panelId,
  onChange,
}: {
  readonly kind: RichFileKind;
  readonly defaultLabel: string;
  readonly ariaLabel: string;
  readonly viewMode: "rendered" | "raw";
  readonly panelId: string;
  readonly onChange: (mode: "rendered" | "raw") => void;
}) {
  if (!isRichPreviewKind(kind)) return null;
  const richLabel = resolveRichTabLabel(kind, defaultLabel);
  return (
    <div
      className="iris-context-tabs iris-wb-seg"
      role="tablist"
      aria-label={ariaLabel}
    >
      {(["rendered", "raw"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          role="tab"
          aria-selected={viewMode === mode}
          aria-controls={panelId}
          className="iris-context-tab"
          onClick={() => {
            onChange(mode);
          }}
        >
          {mode === "rendered" ? richLabel : "Raw"}
        </button>
      ))}
    </div>
  );
}

function RenderedRichBody({
  kind,
  fileName,
  markdownKeyPrefix,
  htmlPreviewUrl,
  panelId,
  displayText,
}: {
  readonly kind: RichFileKind;
  readonly fileName: string;
  readonly markdownKeyPrefix: string;
  readonly htmlPreviewUrl?: string | undefined;
  readonly panelId: string;
  readonly displayText: string;
}) {
  switch (kind) {
    case "markdown":
      return (
        <div id={panelId} role="tabpanel" className="iris-scratch-md">
          <SafeMarkdown content={displayText} keyPrefix={markdownKeyPrefix} />
        </div>
      );
    case "mermaid":
      return (
        <div id={panelId} role="tabpanel" className="iris-scratch-md">
          <MermaidBlock code={displayText} title={fileName} />
        </div>
      );
    case "geojson":
      return (
        <div id={panelId} role="tabpanel" className="iris-scratch-md">
          <MapBlock code={displayText} isGeoJson />
        </div>
      );
    case "html":
      return htmlPreviewUrl === undefined ? null : (
        <div
          id={panelId}
          role="tabpanel"
          className="iris-wb-frame-wrap iris-scratch-pdf-wrap"
        >
          <iframe
            src={htmlPreviewUrl}
            title={fileName}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="iris-wb-iframe"
          />
        </div>
      );
    case "csv":
      return (
        <div id={panelId} role="tabpanel">
          <ScratchCsvTable relativePath={fileName} content={displayText} />
        </div>
      );
    case "json":
    case "text":
      return null;
  }
}

export function RichFilePreviewPanel({
  kind,
  fileName,
  markdownKeyPrefix,
  htmlPreviewUrl,
  viewMode,
  panelId,
  displayText,
}: {
  readonly kind: RichFileKind;
  readonly fileName: string;
  readonly markdownKeyPrefix: string;
  readonly htmlPreviewUrl?: string | undefined;
  readonly viewMode: "rendered" | "raw";
  readonly panelId: string;
  readonly displayText: string;
}) {
  const hasRichMode = isRichPreviewKind(kind);
  if (hasRichMode && viewMode === "rendered") {
    return (
      <RenderedRichBody
        kind={kind}
        fileName={fileName}
        markdownKeyPrefix={markdownKeyPrefix}
        htmlPreviewUrl={htmlPreviewUrl}
        panelId={panelId}
        displayText={displayText}
      />
    );
  }
  const codeLanguage =
    kind === "json" ? "json" : inferCodeLanguageFromPath(fileName);
  return (
    <div
      id={hasRichMode ? panelId : undefined}
      role={hasRichMode ? "tabpanel" : undefined}
      style={{ display: "flex", flex: "1 1 auto", minHeight: 0 }}
    >
      <HighlightedCode
        code={displayText}
        language={codeLanguage}
        className="iris-tool-pre iris-scratch-pre"
      />
    </div>
  );
}
