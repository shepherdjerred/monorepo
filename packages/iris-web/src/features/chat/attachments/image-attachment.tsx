import { Download, ExternalLink, ImageOff, RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { ImageLightbox } from "#src/features/chat/image-lightbox.tsx";

export function AttachmentCaption({
  captionId,
  labelText,
  sizeLabel,
  name,
  downloadUrl,
}: {
  readonly captionId: string;
  readonly labelText: string;
  readonly sizeLabel: string;
  readonly name: string;
  readonly downloadUrl: string;
}) {
  return (
    <figcaption id={captionId} className="iris-attachment-caption">
      <span className="iris-attachment-caption-text">
        {labelText} · {sizeLabel}
      </span>
      <a
        href={downloadUrl}
        download={name}
        className="iris-btn iris-btn-ghost iris-btn-sm"
        aria-label={`Download ${name}`}
      >
        <Download size={13} aria-hidden="true" /> Download
      </a>
    </figcaption>
  );
}

type ImageLoadState = {
  readonly src: string;
  readonly retry: number;
  readonly status: "loading" | "loaded" | "error";
};

function ImageErrorFallback({
  imgSrc,
  name,
  labelText,
  onRetry,
}: {
  readonly imgSrc: string;
  readonly name: string;
  readonly labelText: string;
  readonly onRetry: () => void;
}) {
  return (
    <div
      className="iris-attachment-card iris-attachment-img-error"
      role="status"
    >
      <span className="iris-attachment-card-icon" aria-hidden="true">
        <ImageOff size={18} />
      </span>
      <div className="iris-attachment-card-info">
        <div className="iris-attachment-card-name">Image failed to load</div>
        <div className="iris-message-meta">{labelText}</div>
      </div>
      <div className="iris-attachment-card-actions">
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={onRetry}
        >
          <RefreshCw size={13} aria-hidden="true" /> Retry
        </button>
        <a
          href={imgSrc}
          target="_blank"
          rel="noopener noreferrer"
          className="iris-btn iris-btn-sm"
          aria-label={`Open ${name}`}
        >
          <ExternalLink size={13} aria-hidden="true" /> Open
        </a>
      </div>
    </div>
  );
}

export function ImageAttachment({
  imgSrc,
  downloadUrl,
  name,
  labelText,
  sizeLabel,
  captionId,
  variant,
}: {
  readonly imgSrc: string;
  readonly downloadUrl: string;
  readonly name: string;
  readonly labelText: string;
  readonly sizeLabel: string;
  readonly captionId: string;
  readonly variant: "default" | "user-tile";
}) {
  const thumbImgRef = useRef<HTMLImageElement>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [triggerEl, setTriggerEl] = useState<HTMLImageElement | null>(null);
  const [loadState, setLoadState] = useState<ImageLoadState>({
    src: imgSrc,
    retry: 0,
    status: "loading",
  });

  const activeRetry = loadState.src === imgSrc ? loadState.retry : 0;
  const status = loadState.src === imgSrc ? loadState.status : "loading";
  const effectiveSrc =
    activeRetry === 0
      ? imgSrc
      : `${imgSrc}${imgSrc.includes("?") ? "&" : "?"}retry=${String(activeRetry)}`;

  const handleLoad = () => {
    setLoadState({ src: imgSrc, retry: activeRetry, status: "loaded" });
  };
  const handleError = () => {
    setLoadState({ src: imgSrc, retry: activeRetry, status: "error" });
  };
  const handleRetry = () => {
    setLoadState({ src: imgSrc, retry: activeRetry + 1, status: "loading" });
  };
  const handleInspect = () => {
    setTriggerEl(thumbImgRef.current);
    setLightboxOpen(true);
  };

  const lightbox = (
    <ImageLightbox
      open={lightboxOpen}
      src={effectiveSrc}
      downloadUrl={downloadUrl}
      name={name}
      caption={labelText}
      sizeLabel={sizeLabel}
      triggerEl={triggerEl}
      onClose={() => {
        setLightboxOpen(false);
      }}
    />
  );

  if (variant === "user-tile") {
    if (status === "error") {
      return (
        <ImageErrorFallback
          imgSrc={imgSrc}
          name={name}
          labelText={labelText}
          onRetry={handleRetry}
        />
      );
    }
    return (
      <>
        <button
          type="button"
          className="iris-user-photo-tile"
          aria-label={`Inspect full-size ${name}`}
          onClick={handleInspect}
        >
          <img
            ref={thumbImgRef}
            src={effectiveSrc}
            alt={labelText}
            className="iris-user-photo-tile-img"
            decoding="sync"
            loading="eager"
            data-load-state={status}
            onLoad={handleLoad}
            onError={handleError}
          />
        </button>
        {lightbox}
      </>
    );
  }

  return (
    <figure className="iris-attachment-figure">
      {status === "error" ? (
        <ImageErrorFallback
          imgSrc={imgSrc}
          name={name}
          labelText={labelText}
          onRetry={handleRetry}
        />
      ) : (
        <button
          type="button"
          className="iris-attachment-img-btn"
          aria-label={`Inspect full-size ${name}`}
          onClick={handleInspect}
        >
          <img
            ref={thumbImgRef}
            src={effectiveSrc}
            alt={labelText}
            className="iris-attachment-img"
            decoding="sync"
            loading="eager"
            data-load-state={status}
            onLoad={handleLoad}
            onError={handleError}
          />
        </button>
      )}
      {lightbox}
      <AttachmentCaption
        captionId={captionId}
        labelText={labelText}
        sizeLabel={sizeLabel}
        name={name}
        downloadUrl={downloadUrl}
      />
    </figure>
  );
}
