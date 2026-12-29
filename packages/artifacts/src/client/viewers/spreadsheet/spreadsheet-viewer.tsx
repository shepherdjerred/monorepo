import { Banner, ButtonLink, State, Tabs } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import type { SheetCellAnchor } from "@shepherdjerred/artifacts/contract";
import { skipToken, useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { contentFileUrl, type ViewerProps } from "#client/viewers/types.ts";
import {
  MAX_SPREADSHEET_BYTES,
  type Sheet,
  type SpreadsheetFormat,
} from "#shared/spreadsheet-data.ts";
import { fetchSpreadsheet } from "./fetch.ts";
import { SheetGrid } from "./sheet-grid.tsx";
import "#client/styles/spreadsheet.css";

function Workbook({
  sheets,
  href,
  version,
  adapterRef,
  review,
  onViewChange,
  degraded,
}: ViewerProps & {
  readonly sheets: readonly Sheet[];
  readonly href: string;
  readonly degraded: boolean;
}): React.JSX.Element {
  const [active, setActive] = useState(sheets[0]?.name ?? "");
  const [target, setTarget] = useState<SheetCellAnchor | null>(null);
  const onReveal = useCallback((cell: SheetCellAnchor) => {
    setActive(cell.sheet);
    setTarget(cell);
  }, []);
  const sheet =
    sheets.find((candidate) => candidate.name === active) ?? sheets[0];

  return (
    <div className="ar-sheet-viewer">
      {degraded && (
        <Banner severity="warning" role="status">
          Showing the last available spreadsheet. The refresh failed.
        </Banner>
      )}
      <div className="ar-sheet-toolbar">
        {sheet !== undefined && sheets.length > 1 ? (
          <div className="ar-sheet-tabs">
            <Tabs
              label="Workbook sheets"
              value={sheet.name}
              onChange={(name) => {
                setTarget(null);
                setActive(name);
              }}
              options={sheets.map(({ name }) => ({ label: name, value: name }))}
            />
          </div>
        ) : (
          <span>{sheet?.name}</span>
        )}
        <ButtonLink href={href} download={version.entryPath}>
          <DownloadIcon aria-hidden="true" />
          Download
        </ButtonLink>
      </div>
      {sheet === undefined || sheet.columns === 0 ? (
        <State kind="empty">This sheet has no cells.</State>
      ) : (
        <SheetGrid
          key={sheet.name}
          sheet={sheet}
          path={version.entryPath}
          target={target}
          onReveal={onReveal}
          adapterRef={adapterRef}
          review={review}
          onViewChange={onViewChange}
        />
      )}
    </div>
  );
}

export function SpreadsheetViewer(
  props: ViewerProps & { readonly format: SpreadsheetFormat },
): React.JSX.Element {
  const { version, format } = props;
  const href = contentFileUrl(version, version.entryPath);
  const size = version.files.find(
    (file) => file.path === version.entryPath,
  )?.size;
  const oversized = size !== undefined && size > MAX_SPREADSHEET_BYTES;
  const query = useQuery<QueryOutcome<readonly Sheet[]>>({
    queryKey: ["spreadsheet", href],
    queryFn:
      href === null || oversized
        ? skipToken
        : ({ signal }) => fetchSpreadsheet(href, format, signal),
  });
  const loaded = Loaded.fromQueryOutcome(query);
  if (href === null)
    return <State kind="empty">This version’s files were deleted.</State>;
  if (oversized || loaded.status === "error") {
    return (
      <div className="ar-file-card">
        <State kind={oversized ? "empty" : "error"}>
          {oversized
            ? "Preview supports spreadsheets up to 8 MiB."
            : loaded.status === "error"
              ? Loaded.messageOf(loaded.errors[0].error)
              : ""}
        </State>
        <ButtonLink href={href} download={version.entryPath}>
          Download spreadsheet
        </ButtonLink>
      </div>
    );
  }
  if (loaded.status === "loading")
    return <State kind="loading">Opening spreadsheet…</State>;
  return (
    <Workbook
      key={href}
      {...props}
      sheets={loaded.data}
      href={href}
      degraded={loaded.status === "degraded"}
    />
  );
}
