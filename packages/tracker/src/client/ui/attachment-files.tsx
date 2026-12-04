import { useState } from "react";
import { Dialog } from "@shepherdjerred/console-ui";

/** An uploaded file as an issue or a forum post lists it. */
export type AttachmentFile = {
  id: string;
  filename: string;
  contentType: string;
  width: number | null;
  height: number | null;
  /** Where the file is served. */
  url: string;
};

const isPreviewableImage = (file: AttachmentFile) =>
  file.contentType.startsWith("image/") && file.contentType !== "image/svg+xml";

/** Stored pixel size reserves the image's box before it loads. */
const dimensions = (file: AttachmentFile) =>
  file.width === null || file.height === null
    ? {}
    : { width: file.width, height: file.height };

/**
 * Attached files: images as thumbnails that open a preview dialog, other
 * files as links that open in a new tab.
 */
export function AttachmentFiles({
  files,
  className,
}: {
  files: readonly AttachmentFile[];
  className: string;
}) {
  const [preview, setPreview] = useState<AttachmentFile>();
  return (
    <>
      <div className={className}>
        {files.map((file) =>
          isPreviewableImage(file) ? (
            <button
              key={file.id}
              type="button"
              onClick={() => {
                setPreview(file);
              }}
            >
              <img
                src={file.url}
                alt={file.filename}
                loading="lazy"
                {...dimensions(file)}
              />
              <span>{file.filename}</span>
            </button>
          ) : (
            <a key={file.id} href={file.url} target="_blank" rel="noreferrer">
              {file.filename}
            </a>
          ),
        )}
      </div>
      <Dialog
        title={preview?.filename ?? "Attachment"}
        open={preview !== undefined}
        onOpenChange={(next) => {
          if (!next) {
            setPreview(undefined);
          }
        }}
        size="lg"
      >
        {preview !== undefined && (
          <>
            <img
              className="attachment-preview"
              src={preview.url}
              alt={preview.filename}
              {...dimensions(preview)}
            />
            <a href={preview.url} target="_blank" rel="noreferrer">
              Open original
            </a>
          </>
        )}
      </Dialog>
    </>
  );
}
