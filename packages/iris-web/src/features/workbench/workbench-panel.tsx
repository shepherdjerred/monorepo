import { IrisUiHost } from "@shepherdjerred/iris-ui/react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  Copy,
  Download,
  FileDiff,
  FileText,
  FolderOpen,
  Globe,
  ListChecks,
  Microscope,
  RotateCw,
  Sparkles,
  X,
} from "lucide-react";
import { createElement, useId, useState, type ReactNode } from "react";
import { MobileWorkbenchDialog } from "#src/features/mobile/mobile-workbench-dialog.tsx";
import type { LiveSheetDragHandlers } from "#src/features/mobile/use-sheet-drag.ts";
import { commandCloseAttrs } from "#src/features/shell/menu-hooks.tsx";
import { BrowserLiveView } from "#src/features/workbench/browser-live-view.tsx";
import { ResearchProgressView } from "#src/features/workbench/research-progress-view.tsx";
import { ScratchFilesView } from "#src/features/workbench/scratch-files-view.tsx";
import { SessionPlanView } from "#src/features/workbench/session-plan-view.tsx";
import {
  getWorkbenchTitle,
  useWorkbench,
  useWorkbenchResizer,
  type WorkbenchPayload,
} from "#src/features/workbench/workbench-context.tsx";
import {
  useCopyText,
  WorkbenchObsidianDiffView,
  WorkbenchToolLogView,
} from "#src/features/workbench/workbench-diff-view.tsx";
import { WorkbenchDocumentView } from "#src/features/workbench/workbench-document-view.tsx";
import {
  attachmentDownloadUrl,
  attachmentUrl,
  htmlPreviewUrl,
} from "#src/sync/uploads.ts";

const SUPPORTS_BASE_SELECT =
  typeof CSS !== "undefined" && CSS.supports("appearance", "base-select");

type HtmlPreviewPayload = Extract<WorkbenchPayload, { kind: "html_preview" }>;
type WorkbenchViewProps = {
  readonly item: WorkbenchPayload;
  readonly titleId: string;
  readonly headingAs: "h1" | "h2";
  readonly mobile?: boolean;
  readonly dialogId?: string;
  readonly headerDragProps?: LiveSheetDragHandlers;
  readonly onClose: () => void;
};

const KIND_ICONS: Readonly<Record<WorkbenchPayload["kind"], typeof Sparkles>> =
  {
    browser_live: Globe,
    tool_log: FileText,
    obsidian_diff: FileDiff,
    scratch_files: FolderOpen,
    research_progress: Microscope,
    session_plan: ListChecks,
    document_preview: FileText,
    html_preview: Sparkles,
    ui_widget: Sparkles,
  };

function renderKindIcon(kind: WorkbenchPayload["kind"]): ReactNode {
  return createElement(KIND_ICONS[kind], { size: 15, "aria-hidden": true });
}

function WorkbenchHeader(
  props: Omit<WorkbenchViewProps, "item"> & {
    readonly kind: WorkbenchPayload["kind"];
    readonly title: string;
    readonly actions?: ReactNode;
  },
) {
  const closeAttrs =
    props.dialogId === undefined ? {} : commandCloseAttrs(props.dialogId);
  const closeBtn = (
    <button
      type="button"
      className="iris-icon-btn"
      aria-label="Close workbench"
      onClick={props.onClose}
      {...closeAttrs}
    >
      <X size={16} aria-hidden="true" />
    </button>
  );
  const titleNode = createElement(
    props.mobile === true ? "h1" : props.headingAs,
    {
      id: props.titleId,
      className: "iris-wb-title",
      ...(props.mobile === true
        ? { tabIndex: -1, "data-dialog-focus": "" }
        : {}),
    },
    props.title,
  );
  const main = (
    <div className="iris-wb-header-main">
      <span className="iris-wb-kind-icon">{renderKindIcon(props.kind)}</span>
      {titleNode}
    </div>
  );

  if (props.mobile === true) {
    return (
      <header
        className="iris-wb-header iris-wb-mob-head"
        {...props.headerDragProps}
      >
        <div className="iris-wb-mob-row-top">
          {main}
          {closeBtn}
        </div>
        {props.actions === undefined ? null : (
          <div className="iris-wb-mob-row-actions">{props.actions}</div>
        )}
      </header>
    );
  }

  return (
    <header className="iris-wb-header">
      {main}
      <div className="iris-wb-header-actions">
        {props.actions}
        {closeBtn}
      </div>
    </header>
  );
}

function HtmlPreviewWorkbench(
  props: Omit<WorkbenchViewProps, "item"> & {
    readonly item: HtmlPreviewPayload;
  },
) {
  const { item, ...headerProps } = props;
  const [selectedRef, setSelectedRef] = useState(item.part.blobRef);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [reloadKey, setReloadKey] = useState(0);
  const { copied, copy } = useCopyText();

  const revisions = item.revisions ?? [];
  const activeRev = revisions.find((r) => r.part.blobRef === selectedRef);
  const part = activeRev?.part ?? item.part;
  const title = activeRev?.title ?? item.title;
  const previewSrc = htmlPreviewUrl(item.sessionId, part.blobRef);
  const sourceHref = attachmentUrl(item.sessionId, part.blobRef, part.name);
  const downloadHref = attachmentDownloadUrl(
    item.sessionId,
    part.blobRef,
    part.name,
  );

  const sourceQuery = useQuery({
    queryKey: ["iris-html-source", item.sessionId, part.blobRef],
    queryFn: async ({ signal }) => {
      const res = await fetch(sourceHref, { signal });
      if (!res.ok) {
        throw new Error(`Could not load source (${String(res.status)})`);
      }
      return res.text();
    },
    enabled: viewMode === "source",
    staleTime: 60_000,
  });

  return (
    <>
      <WorkbenchHeader
        {...headerProps}
        kind="html_preview"
        title={title}
        actions={
          <>
            <div
              className="iris-context-tabs iris-wb-seg"
              role="tablist"
              aria-label="Artifact view mode"
            >
              {(["preview", "source"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === tab}
                  className="iris-context-tab"
                  onClick={() => {
                    setViewMode(tab);
                  }}
                >
                  {tab === "preview" ? "Preview" : "Source"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="iris-ui-util-btn"
              aria-label="Reload preview"
              data-iris-tooltip="Reload"
              onClick={() => {
                if (viewMode === "source") void sourceQuery.refetch();
                else setReloadKey((k) => k + 1);
              }}
            >
              <RotateCw size={13} aria-hidden="true" />
            </button>
            <a
              href={downloadHref}
              download={part.name}
              className="iris-ui-util-btn"
              aria-label={`Download ${part.name}`}
              data-iris-tooltip={`Download ${part.name}`}
            >
              <Download size={13} aria-hidden="true" />
            </a>
          </>
        }
      />
      {revisions.length > 1 ? (
        <div className="iris-wb-subbar">
          <label className="iris-message-meta" htmlFor={`${props.titleId}-rev`}>
            Version
          </label>
          <select
            id={`${props.titleId}-rev`}
            name="workbench-revision"
            className="iris-native-select iris-wb-select"
            value={part.blobRef}
            onChange={(event) => {
              setSelectedRef(event.target.value);
            }}
          >
            {SUPPORTS_BASE_SELECT ? (
              <button type="button">{createElement("selectedcontent")}</button>
            ) : null}
            {revisions.map((rev, idx) => (
              <option key={rev.part.blobRef} value={rev.part.blobRef}>
                v{String(idx + 1)} · {rev.title}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {viewMode === "preview" ? (
        <div className="iris-wb-frame-wrap">
          <iframe
            key={`${part.blobRef}-${String(reloadKey)}`}
            src={previewSrc}
            title={title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="iris-wb-iframe"
          />
        </div>
      ) : (
        <div className="iris-wb-source-wrap">
          <div className="iris-wb-source-bar">
            <span className="iris-message-meta">{part.name}</span>
            <button
              type="button"
              className="iris-btn iris-btn-sm"
              disabled={sourceQuery.data === undefined}
              onClick={() => {
                if (sourceQuery.data !== undefined) void copy(sourceQuery.data);
              }}
            >
              {copied ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              {copied ? "Copied" : "Copy source"}
            </button>
          </div>
          {sourceQuery.isPending ? (
            <p className="iris-message-meta">Loading HTML source…</p>
          ) : sourceQuery.error === null ? (
            <pre className="iris-tool-pre iris-wb-source-pre">
              <code>{sourceQuery.data}</code>
            </pre>
          ) : (
            <p className="iris-error-banner" role="alert">
              {sourceQuery.error.message}
            </p>
          )}
        </div>
      )}
    </>
  );
}

function renderWorkbenchBody(
  item: Exclude<WorkbenchPayload, { kind: "html_preview" }>,
): ReactNode {
  switch (item.kind) {
    case "ui_widget":
      return (
        <IrisUiHost
          instanceId={`wb:${item.messageId}:${item.part.partId}`}
          part={item.part}
          workerUrl="/api/sandbox-worker.js"
          onHostAction={item.onHostAction}
        />
      );
    case "browser_live":
      return <BrowserLiveView initialTabId={item.initialTabId} />;
    case "tool_log":
      return <WorkbenchToolLogView {...item} />;
    case "scratch_files":
      return <ScratchFilesView {...item} />;
    case "research_progress":
      return <ResearchProgressView sessionId={item.sessionId} />;
    case "session_plan":
      return <SessionPlanView sessionId={item.sessionId} />;
    case "document_preview":
      return (
        <WorkbenchDocumentView
          key={`${item.sessionId}:${item.part.blobRef}`}
          sessionId={item.sessionId}
          part={item.part}
          title={item.title}
        />
      );
    case "obsidian_diff":
      return <WorkbenchObsidianDiffView {...item} />;
  }
}

function WorkbenchContent(props: WorkbenchViewProps) {
  const { item, ...headerProps } = props;
  if (item.kind === "html_preview") {
    return (
      <HtmlPreviewWorkbench
        key={`${item.sessionId}:${item.part.blobRef}`}
        {...headerProps}
        item={item}
      />
    );
  }
  return (
    <>
      <WorkbenchHeader
        {...headerProps}
        kind={item.kind}
        title={getWorkbenchTitle(item)}
      />
      <div className="iris-wb-scroll-body">{renderWorkbenchBody(item)}</div>
    </>
  );
}

export function WorkbenchPanel() {
  const { item, widthPx, isDesktop, closeWorkbench } = useWorkbench();
  const { dragging, resizerProps } = useWorkbenchResizer();
  const titleId = useId();

  if (item === null) return null;
  if (!isDesktop) {
    return (
      <MobileWorkbenchDialog
        onClose={closeWorkbench}
        renderContent={(ctx) => (
          <WorkbenchContent item={item} headingAs="h1" mobile {...ctx} />
        )}
      />
    );
  }

  return (
    <>
      <div className="iris-workbench-resizer" {...resizerProps} />
      <aside
        className="iris-workbench-pane"
        aria-label={getWorkbenchTitle(item)}
        style={{ width: `${String(widthPx)}px` }}
      >
        <WorkbenchContent
          item={item}
          titleId={titleId}
          headingAs="h2"
          onClose={closeWorkbench}
        />
        {dragging ? (
          <div className="iris-workbench-drag-shield" aria-hidden="true" />
        ) : null}
      </aside>
    </>
  );
}
