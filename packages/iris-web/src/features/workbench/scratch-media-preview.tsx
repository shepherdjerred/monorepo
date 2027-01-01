import {
  Download,
  ExternalLink,
  File,
  ImageOff,
  RefreshCw,
} from "lucide-react";
import { useRef, useState } from "react";
import { ImageLightbox } from "#src/features/chat/image-lightbox.tsx";
import {
  formatScratchBytes,
  scratchDownloadUrl,
  scratchRawUrl,
  type ScratchFileSummary,
  type ScratchPreviewKind,
} from "#src/features/workbench/scratch-files-helpers.ts";

function ScratchMediaHeader({
  entry,
  rawUrl,
  downloadUrl,
  showOpenInTab,
}: {
  readonly entry: ScratchFileSummary;
  readonly rawUrl: string;
  readonly downloadUrl: string;
  readonly showOpenInTab: boolean;
}) {
  return (
    <div className="iris-wb-path-row">
      <code className="iris-inline-code iris-scratch-preview-path">
        {entry.relativePath}
      </code>
      <div className="iris-wb-path-actions">
        <span className="iris-pill">{formatScratchBytes(entry.sizeBytes)}</span>
        {showOpenInTab ? (
          <a
            href={rawUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="iris-btn iris-btn-sm"
            aria-label={`Open ${entry.name} in new tab`}
          >
            <ExternalLink size={13} aria-hidden="true" /> Open
          </a>
        ) : null}
        <a
          href={downloadUrl}
          download={entry.name}
          className="iris-btn iris-btn-sm"
          aria-label={`Download ${entry.name}`}
        >
          <Download size={13} aria-hidden="true" /> Download
        </a>
      </div>
    </div>
  );
}

function ScratchImageBody({
  entry,
  rawUrl,
  downloadUrl,
}: {
  readonly entry: ScratchFileSummary;
  readonly rawUrl: string;
  readonly downloadUrl: string;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [triggerEl, setTriggerEl] = useState<HTMLImageElement | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [errored, setErrored] = useState(false);

  const src =
    retryCount === 0 ? rawUrl : `${rawUrl}&retry=${String(retryCount)}`;

  if (errored) {
    return (
      <div className="iris-wb-empty iris-scratch-binary">
        <ImageOff size={24} aria-hidden="true" />
        <p>Could not preview {entry.name}</p>
        <div
          className="iris-wb-path-actions"
          style={{ display: "flex", gap: "0.4rem" }}
        >
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={() => {
              setErrored(false);
              setRetryCount((n) => n + 1);
            }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Retry
          </button>
          <a
            href={downloadUrl}
            download={entry.name}
            className="iris-btn iris-btn-sm"
          >
            <Download size={13} aria-hidden="true" /> Download
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="iris-scratch-media-stage">
      <button
        type="button"
        className="iris-scratch-img-btn"
        aria-label={`Inspect full-size ${entry.name}`}
        onClick={() => {
          setTriggerEl(imgRef.current);
          setLightboxOpen(true);
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={entry.relativePath}
          className="iris-scratch-img"
          loading="eager"
          onError={() => {
            setErrored(true);
          }}
        />
      </button>
      <ImageLightbox
        open={lightboxOpen}
        src={src}
        downloadUrl={downloadUrl}
        name={entry.name}
        caption={entry.relativePath}
        sizeLabel={formatScratchBytes(entry.sizeBytes)}
        triggerEl={triggerEl}
        onClose={() => {
          setLightboxOpen(false);
        }}
      />
    </div>
  );
}

export function ScratchMediaPreview({
  sessionId,
  entry,
  kind,
}: {
  readonly sessionId: string;
  readonly entry: ScratchFileSummary;
  readonly kind: Extract<
    ScratchPreviewKind,
    "image" | "pdf" | "video" | "audio" | "binary"
  >;
}) {
  const rawUrl = scratchRawUrl(sessionId, entry.relativePath);
  const downloadUrl = scratchDownloadUrl(sessionId, entry.relativePath);

  return (
    <div className="iris-scratch-preview">
      <ScratchMediaHeader
        entry={entry}
        rawUrl={rawUrl}
        downloadUrl={downloadUrl}
        showOpenInTab={kind !== "binary"}
      />

      {kind === "image" ? (
        <ScratchImageBody
          key={entry.relativePath}
          entry={entry}
          rawUrl={rawUrl}
          downloadUrl={downloadUrl}
        />
      ) : kind === "pdf" ? (
        <div className="iris-wb-frame-wrap iris-scratch-pdf-wrap">
          <object
            data={rawUrl}
            type="application/pdf"
            aria-label={entry.relativePath}
            className="iris-wb-iframe"
          >
            <div className="iris-wb-empty">
              <p className="iris-message-meta">
                Inline PDF preview isn&apos;t available in this browser.
              </p>
              <a
                href={rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="iris-btn iris-btn-sm"
              >
                <ExternalLink size={13} aria-hidden="true" /> Open {entry.name}
              </a>
            </div>
          </object>
        </div>
      ) : kind === "video" ? (
        <div className="iris-scratch-media-stage">
          <video
            key={rawUrl}
            src={rawUrl}
            controls
            playsInline
            preload="metadata"
            className="iris-scratch-video"
          >
            <track kind="captions" />
          </video>
        </div>
      ) : kind === "audio" ? (
        <div className="iris-scratch-media-stage iris-scratch-audio-stage">
          <audio
            key={rawUrl}
            src={rawUrl}
            controls
            preload="metadata"
            className="iris-scratch-audio"
          >
            <track kind="captions" />
          </audio>
        </div>
      ) : (
        <div className="iris-wb-empty iris-scratch-binary">
          <File size={24} aria-hidden="true" />
          <p>Binary file · {formatScratchBytes(entry.sizeBytes)}</p>
          <a
            href={downloadUrl}
            download={entry.name}
            className="iris-btn iris-btn-sm"
          >
            <Download size={13} aria-hidden="true" /> Download {entry.name}
          </a>
        </div>
      )}
    </div>
  );
}
