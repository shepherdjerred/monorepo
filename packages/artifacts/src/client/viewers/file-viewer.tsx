import { ButtonLink, State } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, FileCodeIcon, FileIcon } from "lucide-react";
import { useRef } from "react";
import { formatBytes } from "#client/lib/format.ts";
import { CodeBlock } from "./code-block.tsx";
import { fetchMarkdownDocument } from "./markdown-diff-rows.ts";
import { previewLanguageForFile } from "./code/shiki-highlighter.ts";
import { contentFileUrl, type ViewerProps } from "./types.ts";
import { useDocAnchorAdapter } from "./use-adapter-registration.ts";

const MAX_PREVIEW_BYTES = 1024 * 1024;

function FileDownloadCard({
  title,
  entryPath,
  meta,
  href,
}: {
  readonly title: string;
  readonly entryPath: string;
  readonly meta: string;
  readonly href: string | null;
}): React.JSX.Element {
  return (
    <div className="ar-file-card" data-testid="file-card">
      <FileIcon aria-hidden="true" />
      <div>
        <h2>{title}</h2>
        <p>{meta}</p>
      </div>
      {href === null ? (
        <State kind="empty">This version’s files were deleted.</State>
      ) : (
        <ButtonLink variant="primary" href={href} download={entryPath}>
          <DownloadIcon aria-hidden="true" />
          Download
        </ButtonLink>
      )}
    </div>
  );
}

function FileSourcePreview({
  title,
  entryPath,
  meta,
  href,
  language,
  commentMode,
  adapterRef,
  onViewChange,
}: {
  readonly title: string;
  readonly entryPath: string;
  readonly meta: string;
  readonly href: string;
  readonly language: string | null;
  readonly commentMode: boolean;
  readonly adapterRef: ViewerProps["adapterRef"];
  readonly onViewChange: () => void;
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const source = useQuery<QueryOutcome<string>>({
    queryKey: ["file-preview", href],
    queryFn: ({ signal }) => fetchMarkdownDocument(href, signal),
  });
  const loaded = Loaded.fromQueryOutcome(source);

  useDocAnchorAdapter({
    entryPath,
    contentRef,
    scrollRef,
    adapterRef,
    onViewChange,
    observeKey:
      loaded.status === "done" || loaded.status === "degraded"
        ? loaded.data
        : null,
  });

  if (loaded.status === "error") {
    return (
      <FileDownloadCard
        title={title}
        entryPath={entryPath}
        meta={meta}
        href={href}
      />
    );
  }

  if (loaded.status === "loading") {
    return <State kind="loading">Loading file preview…</State>;
  }

  return (
    <div
      className="ar-file-preview-scroll"
      ref={scrollRef}
      onScroll={onViewChange}
      data-testid="file-preview"
    >
      <div
        className="ar-file-preview"
        ref={contentRef}
        data-commenting={commentMode}
      >
        <div className="ar-file-preview-head">
          <div className="ar-file-preview-meta">
            <FileCodeIcon aria-hidden="true" size={16} />
            <div>
              <h2>{title}</h2>
              <p>{meta}</p>
            </div>
          </div>
          <ButtonLink variant="primary" href={href} download={entryPath}>
            <DownloadIcon aria-hidden="true" />
            Download
          </ButtonLink>
        </div>
        <CodeBlock
          code={loaded.data}
          language={language ?? undefined}
          filename={entryPath}
          showLineNumbers
          onRendered={onViewChange}
        />
      </div>
    </div>
  );
}

/**
 * Renders recognized text and source files (`<= 1 MiB`) with syntax
 * highlighting, line numbers and comment anchors (`SJ-296`); binary or
 * oversized files fall back to a download card.
 */
export function FileViewer({
  artifact,
  version,
  review,
  adapterRef,
  onViewChange,
}: ViewerProps): React.JSX.Element {
  const file = version.files.find(
    (candidate) => candidate.path === version.entryPath,
  );
  const href = contentFileUrl(version, version.entryPath);
  const previewLang = previewLanguageForFile(
    version.entryPath,
    file?.mediaType,
  );
  const canPreview =
    href !== null &&
    previewLang !== undefined &&
    (file === undefined || file.size <= MAX_PREVIEW_BYTES);

  const meta =
    file === undefined
      ? version.entryPath
      : `${version.entryPath} · ${formatBytes(file.size)} · ${file.mediaType}`;

  if (!canPreview) {
    adapterRef.current = null;
    return (
      <FileDownloadCard
        title={artifact.title}
        entryPath={version.entryPath}
        meta={meta}
        href={href}
      />
    );
  }

  return (
    <FileSourcePreview
      title={artifact.title}
      entryPath={version.entryPath}
      meta={meta}
      href={href}
      language={previewLang}
      commentMode={review?.commentMode === true}
      adapterRef={adapterRef}
      onViewChange={onViewChange}
    />
  );
}
