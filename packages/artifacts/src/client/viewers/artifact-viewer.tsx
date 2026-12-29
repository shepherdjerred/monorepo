import { State } from "@shepherdjerred/console-ui";
import { noop } from "#client/lib/noop.ts";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { useCallback, useRef, useState } from "react";
import { FileViewer } from "./file-viewer.tsx";
import { FrameViewer } from "./frame-viewer.tsx";
import { ImageViewer } from "./image-viewer.tsx";
import { MarkdownViewer } from "./markdown-viewer.tsx";
import { PinsOverlay } from "./pins-overlay.tsx";
import type {
  AnchorAdapter,
  HostInput,
  PresetId,
  ReviewState,
  ViewerArtifact,
  ViewerMode,
  ViewerStateBridge,
} from "./types.ts";
import { VideoViewer } from "./video-viewer.tsx";

// pdf.js and the terminal player are the two big dependencies; load them when
// a board or a focused view actually shows one.
async function loadPdfViewer() {
  const module = await import("./pdf-viewer.tsx");
  return { default: module.PdfViewer };
}
async function loadCastViewer() {
  const module = await import("./cast-viewer.tsx");
  return { default: module.CastViewer };
}
async function loadSpreadsheetViewer() {
  const module = await import("./spreadsheet/spreadsheet-viewer.tsx");
  return { default: module.SpreadsheetViewer };
}
async function loadWorkbookViewer() {
  const module = await import("./workbook/workbook-viewer.tsx");
  return { default: module.WorkbookViewer };
}
const viewerLoading = () => <State kind="loading">Loading viewer…</State>;
const PdfViewer = queryComponent(
  "artifacts:pdf-viewer",
  loadPdfViewer,
  viewerLoading,
);
const CastViewer = queryComponent(
  "artifacts:cast-viewer",
  loadCastViewer,
  viewerLoading,
);
const SpreadsheetViewer = queryComponent(
  "artifacts:spreadsheet-viewer",
  loadSpreadsheetViewer,
  viewerLoading,
);
const WorkbookViewer = queryComponent(
  "artifacts:workbook-viewer",
  loadWorkbookViewer,
  viewerLoading,
);
import type { VersionView } from "@shepherdjerred/artifacts/procedures";

export type ArtifactViewerProps = {
  readonly artifact: ViewerArtifact;
  readonly version: VersionView;
  readonly mode: ViewerMode;
  readonly active?: boolean;
  readonly onActiveChange?: (active: boolean) => void;
  readonly review?: ReviewState | null;
  readonly state?: ViewerStateBridge | null | undefined;
  readonly preset?: PresetId;
  /** Called whenever the view inside the stage changed (scroll, resize, load). */
  readonly onViewChange?: (() => void) | undefined;
  /** Wheel and gesture input a live frame forwarded for the host's camera. */
  readonly onHostInput?: ((input: HostInput) => void) | undefined;
  /** Receives the stage's adapter so a page can reveal a thread's anchor. */
  readonly adapterRef?: { current: AnchorAdapter | null };
  /** Opens Markdown diff mode comparing `baseVersionNumber` to the shown version. */
  readonly onOpenDiff?: ((baseVersionNumber: number) => void) | undefined;
  readonly workbookRevision?: number | undefined;
};

/**
 * The one viewer switch. Every kind renders inside the same stage: the stage
 * owns the pins overlay and, in comment mode, turns a click into an anchor
 * through the viewer's `AnchorAdapter`.
 */
export function ArtifactViewer({
  artifact,
  version,
  mode,
  active = false,
  onActiveChange,
  review = null,
  state = null,
  preset = "desktop",
  adapterRef,
  onViewChange: onViewChanged,
  onHostInput,
  onOpenDiff,
  workbookRevision,
}: ArtifactViewerProps): React.JSX.Element {
  const ownAdapter = useRef<AnchorAdapter | null>(null);
  const adapter = adapterRef ?? ownAdapter;
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [tick, setTick] = useState(0);
  // Read through a ref so a parent's callback never remounts the bridge.
  const viewChanged = useRef(onViewChanged);
  viewChanged.current = onViewChanged;
  const onViewChange = useCallback(() => {
    setTick((value) => value + 1);
    viewChanged.current?.();
  }, []);

  const props = {
    artifact,
    version,
    mode,
    active,
    onActiveChange: onActiveChange ?? noop,
    review,
    state,
    adapterRef: adapter,
    onViewChange,
    onHostInput,
    preset,
  };

  const commenting = review?.commentMode === true;

  function place(event: React.MouseEvent): void {
    if (review?.commentMode !== true) return;
    if (
      event.target instanceof Element &&
      event.target.closest(".ar-pin, [data-workbook-embed]") !== null
    )
      return;
    const point = { x: event.clientX, y: event.clientY };
    const current = adapter.current;
    const anchor = current?.toAnchor(point) ?? null;
    if (current === null || anchor === null) return;
    event.preventDefault();
    event.stopPropagation();
    const { onPlace } = review;
    void (current.probe?.(point) ?? Promise.resolve(anchor)).then((refined) => {
      onPlace(refined ?? anchor, point);
    });
  }

  return (
    <div
      className="ar-stage"
      ref={setStage}
      data-kind={artifact.kind}
      data-mode={mode}
      data-commenting={commenting}
      onClickCapture={place}
    >
      <Viewer
        {...props}
        onOpenDiff={onOpenDiff}
        workbookRevision={workbookRevision}
      />
      {review === null ? null : (
        <PinsOverlay
          pins={review.pins}
          adapterRef={adapter}
          stage={stage}
          tick={tick}
          selectedId={review.selectedId}
          onSelect={review.onSelect}
        />
      )}
    </div>
  );
}

function Viewer(
  props: Parameters<typeof FrameViewer>[0] & {
    readonly onOpenDiff?: ((baseVersionNumber: number) => void) | undefined;
    readonly workbookRevision?: number | undefined;
  },
): React.JSX.Element {
  switch (props.artifact.kind) {
    case "html":
    case "site":
    case "mermaid":
      return <FrameViewer {...props} />;
    case "pdf":
      return <PdfViewer {...props} />;
    case "image":
      return <ImageViewer {...props} />;
    case "video":
      return <VideoViewer {...props} />;
    case "markdown":
      return <MarkdownViewer {...props} />;
    case "cast":
      return <CastViewer {...props} />;
    case "workbook":
      return <WorkbookViewer {...props} revision={props.workbookRevision} />;
    case "file": {
      const extension = /\.(csv|xlsx)$/iu
        .exec(props.version.entryPath)?.[1]
        ?.toLowerCase();
      return extension === "csv" || extension === "xlsx" ? (
        <SpreadsheetViewer {...props} format={extension} />
      ) : (
        <FileViewer {...props} />
      );
    }
  }
}
