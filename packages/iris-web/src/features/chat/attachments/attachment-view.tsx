import type { FilePart } from "@shepherdjerred/iris-protocol/messages";
import {
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Film,
  Music,
  PanelRightOpen,
  Paperclip,
} from "lucide-react";
import { useId } from "react";
import {
  AttachmentCaption,
  ImageAttachment,
} from "#src/features/chat/attachments/image-attachment.tsx";
import { HtmlVisualizerAttachment } from "#src/features/chat/attachments/html-visualizer-attachment.tsx";
import {
  useWorkbench,
  type HtmlArtifactRevision,
} from "#src/features/workbench/workbench-context.tsx";
import { isInlineDocumentAttachment } from "#src/features/workbench/workbench-document-view.tsx";
import {
  attachmentDownloadUrl,
  attachmentThumbnailUrl,
  attachmentUrl,
  isHtmlAttachment,
  isRasterImageMediaType,
  isThumbnailImageAttachment,
} from "#src/sync/uploads.ts";

const MEDIA_TYPE_EXT_LABELS: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "text/plain": "TXT",
  "text/markdown": "MD",
  "text/csv": "CSV",
  "application/json": "JSON",
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatAttachmentExt(name: string, mediaType: string): string {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).trim();
    if (ext.length > 0 && ext.length <= 6) return ext.toUpperCase();
  }
  const base = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  const mapped = MEDIA_TYPE_EXT_LABELS[base];
  if (mapped !== undefined) return mapped;
  const sub = base.split("/")[1];
  return sub !== undefined && sub.length > 0 && sub.length <= 8
    ? sub.toUpperCase()
    : "FILE";
}

const CARD_TRIGGER_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "0.65rem",
  padding: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  textAlign: "left",
  cursor: "pointer",
} as const;

const USER_TILE_BUTTON_STYLE = {
  font: "inherit",
  textAlign: "left",
  cursor: "pointer",
} as const;

function FileTypeIcon({
  mediaType,
  name,
}: {
  readonly mediaType: string;
  readonly name: string;
}) {
  const lower = name.toLowerCase();
  if (
    mediaType.includes("csv") ||
    mediaType.includes("spreadsheet") ||
    lower.endsWith(".csv") ||
    lower.endsWith(".tsv")
  ) {
    return <FileSpreadsheet size={18} aria-hidden="true" />;
  }
  if (
    mediaType === "application/pdf" ||
    mediaType.startsWith("text/") ||
    isInlineDocumentAttachment(mediaType, name)
  ) {
    return <FileText size={18} aria-hidden="true" />;
  }
  if (mediaType.startsWith("video/")) {
    return <Film size={18} aria-hidden="true" />;
  }
  if (mediaType.startsWith("audio/")) {
    return <Music size={18} aria-hidden="true" />;
  }
  if (mediaType.includes("zip") || mediaType.includes("tar")) {
    return <FileArchive size={18} aria-hidden="true" />;
  }
  return <Paperclip size={18} aria-hidden="true" />;
}

function UserDocTile({
  part,
  downloadUrl,
  onOpenInline,
  sizeLabel,
}: {
  readonly part: FilePart;
  readonly downloadUrl: string;
  readonly onOpenInline?: (() => void) | undefined;
  readonly sizeLabel: string;
}) {
  const extLabel = formatAttachmentExt(part.name, part.mediaType);
  const content = (
    <>
      <span className="iris-user-doc-icon" aria-hidden="true">
        <FileTypeIcon mediaType={part.mediaType} name={part.name} />
      </span>
      <span className="iris-user-doc-name">{part.name}</span>
      <span className="iris-user-doc-meta">
        {extLabel} · {sizeLabel}
      </span>
    </>
  );

  if (onOpenInline !== undefined) {
    return (
      <button
        type="button"
        className="iris-user-doc-tile"
        style={USER_TILE_BUTTON_STYLE}
        aria-label={`Open ${part.name} (${extLabel}, ${sizeLabel})`}
        onClick={onOpenInline}
      >
        {content}
      </button>
    );
  }

  return (
    <a
      href={downloadUrl}
      download={part.name}
      className="iris-user-doc-tile"
      aria-label={`Download ${part.name} (${extLabel}, ${sizeLabel})`}
    >
      {content}
    </a>
  );
}

export function AttachmentView({
  sessionId,
  part,
  htmlRevisions,
  variant = "default",
}: {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly htmlRevisions?: readonly HtmlArtifactRevision[] | undefined;
  readonly variant?: "default" | "user-tile" | undefined;
}) {
  const captionId = useId();
  const { openWorkbench } = useWorkbench();
  const inlineUrl = attachmentUrl(sessionId, part.blobRef, part.name);
  const downloadUrl = attachmentDownloadUrl(sessionId, part.blobRef, part.name);
  const labelText = part.caption ?? part.name;
  const sizeLabel = formatFileSize(part.sizeBytes);

  if (isHtmlAttachment(part.mediaType, part.name)) {
    return (
      <HtmlVisualizerAttachment
        sessionId={sessionId}
        part={part}
        sizeLabel={sizeLabel}
        htmlRevisions={htmlRevisions}
      />
    );
  }

  if (isThumbnailImageAttachment(part.mediaType, part.name)) {
    const imgSrc = isRasterImageMediaType(part.mediaType)
      ? inlineUrl
      : attachmentThumbnailUrl(sessionId, part.blobRef);
    return (
      <ImageAttachment
        imgSrc={imgSrc}
        downloadUrl={downloadUrl}
        name={part.name}
        labelText={labelText}
        sizeLabel={sizeLabel}
        captionId={captionId}
        variant={variant}
      />
    );
  }

  if (part.mediaType.startsWith("video/")) {
    return (
      <figure className="iris-attachment-figure">
        <video
          controls
          playsInline
          preload="metadata"
          width={640}
          height={360}
          src={inlineUrl}
          className="iris-attachment-video"
          aria-labelledby={captionId}
        >
          <track kind="captions" />
        </video>
        <AttachmentCaption
          captionId={captionId}
          labelText={labelText}
          sizeLabel={sizeLabel}
          name={part.name}
          downloadUrl={downloadUrl}
        />
      </figure>
    );
  }

  if (part.mediaType.startsWith("audio/")) {
    return (
      <figure className="iris-attachment-figure iris-attachment-audio-card">
        <AttachmentCaption
          captionId={captionId}
          labelText={labelText}
          sizeLabel={sizeLabel}
          name={part.name}
          downloadUrl={downloadUrl}
        />
        <audio
          controls
          preload="metadata"
          src={inlineUrl}
          className="iris-attachment-audio"
          aria-labelledby={captionId}
        >
          <track kind="captions" />
        </audio>
      </figure>
    );
  }

  const canOpenInline = isInlineDocumentAttachment(part.mediaType, part.name);
  const openInWorkbench = () => {
    openWorkbench({
      kind: "document_preview",
      sessionId,
      part,
      title: labelText,
    });
  };

  if (variant === "user-tile") {
    return (
      <UserDocTile
        part={part}
        downloadUrl={downloadUrl}
        onOpenInline={canOpenInline ? openInWorkbench : undefined}
        sizeLabel={sizeLabel}
      />
    );
  }

  if (canOpenInline) {
    return (
      <div className="iris-attachment-card">
        <button
          type="button"
          className="iris-attachment-card-info"
          style={CARD_TRIGGER_STYLE}
          aria-label={`Open ${labelText} in Workbench`}
          onClick={openInWorkbench}
        >
          <span className="iris-attachment-card-icon">
            <FileTypeIcon mediaType={part.mediaType} name={part.name} />
          </span>
          <span style={{ minWidth: 0 }}>
            <span
              className="iris-attachment-card-name"
              style={{ display: "block" }}
            >
              {part.name}
            </span>
            <span className="iris-message-meta">
              <span>{part.caption ?? part.mediaType}</span>
              <span>·</span>
              <span>{sizeLabel}</span>
            </span>
          </span>
        </button>
        <div className="iris-attachment-card-actions">
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            aria-label={`Open ${part.name}`}
            onClick={openInWorkbench}
          >
            <PanelRightOpen size={13} aria-hidden="true" /> Open
          </button>
          <a
            href={downloadUrl}
            download={part.name}
            className="iris-ui-util-btn"
            aria-label={`Download ${part.name}`}
            data-iris-tooltip={`Download ${part.name}`}
          >
            <Download size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="iris-attachment-card">
      <span className="iris-attachment-card-icon">
        <FileTypeIcon mediaType={part.mediaType} name={part.name} />
      </span>
      <div className="iris-attachment-card-info">
        <div className="iris-attachment-card-name">{part.name}</div>
        <div className="iris-message-meta">
          <span>{part.caption ?? part.mediaType}</span>
          <span>·</span>
          <span>{sizeLabel}</span>
        </div>
      </div>
      <div className="iris-attachment-card-actions">
        <a
          href={downloadUrl}
          download={part.name}
          className="iris-btn iris-btn-sm"
          aria-label={`Download ${part.name}`}
        >
          <Download size={13} aria-hidden="true" /> Download
        </a>
      </div>
    </div>
  );
}
