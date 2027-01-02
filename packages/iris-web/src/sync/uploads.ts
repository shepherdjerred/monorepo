import { z } from "zod";

export const UploadedAttachmentSchema = z.object({
  blobRef: z.string().min(1),
  name: z.string().min(1),
  mediaType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
});
export type UploadedAttachment = z.infer<typeof UploadedAttachmentSchema>;

export type ComposerAttachment = UploadedAttachment & {
  readonly localFile?: File;
  readonly localPreviewUrl?: string;
};

export function stageDraftFiles(files: readonly File[]): ComposerAttachment[] {
  return files.map((file) => {
    const mediaType = file.type || "application/octet-stream";
    const localPreviewUrl = isRasterImageMediaType(mediaType)
      ? URL.createObjectURL(file)
      : undefined;
    return {
      blobRef: `local-${crypto.randomUUID().slice(0, 8)}`,
      name: file.name || "attachment.bin",
      mediaType,
      sizeBytes: file.size,
      localFile: file,
      ...(localPreviewUrl === undefined ? {} : { localPreviewUrl }),
    };
  });
}

const RASTER_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const THUMBNAIL_IMAGE_EXTENSIONS = [
  ".heic",
  ".heif",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
] as const;

export function isRasterImageMediaType(mediaType: string): boolean {
  const base = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return RASTER_IMAGE_TYPES.has(base);
}

export function isThumbnailImageAttachment(
  mediaType: string,
  filename: string,
): boolean {
  if (isRasterImageMediaType(mediaType)) return true;
  const base = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "image/heic" || base === "image/heif") return true;
  const lower = filename.toLowerCase();
  return THUMBNAIL_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function attachmentThumbnailUrl(
  sessionId: string,
  blobRef: string,
): string {
  const filename = blobRef.replace(/^attachments\//u, "");
  return `/api/thumbnails/${encodeURIComponent(sessionId)}/${encodeURIComponent(filename)}`;
}

export function isHtmlAttachment(mediaType: string, filename: string): boolean {
  const base = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "text/html") return true;
  const lower = filename.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

export type HtmlPreviewTheme = "light" | "dark";

export function htmlPreviewUrl(
  sessionId: string,
  blobRef: string,
  theme?: HtmlPreviewTheme,
): string {
  const filename = blobRef.replace(/^attachments\//u, "");
  const base = `/api/previews/${encodeURIComponent(sessionId)}/${encodeURIComponent(filename)}`;
  if (theme === undefined) return base;
  return `${base}?theme=${theme}`;
}

export async function uploadSessionFile(
  sessionId: string,
  file: File,
): Promise<UploadedAttachment> {
  const form = new FormData();
  form.append("file", file, file.name || "attachment.bin");
  const response = await fetch(
    `/api/uploads?sessionId=${encodeURIComponent(sessionId)}`,
    {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!response.ok) {
    throw new Error(`Upload failed (${String(response.status)})`);
  }
  const raw: unknown = await response.json();
  return UploadedAttachmentSchema.parse(raw);
}

export function attachmentUrl(
  sessionId: string,
  blobRef: string,
  displayName?: string,
): string {
  const filename = blobRef.replace(/^attachments\//u, "");
  const base = `/api/attachments/${encodeURIComponent(sessionId)}/${encodeURIComponent(filename)}`;
  if (displayName === undefined || displayName === "") return base;
  return `${base}?name=${encodeURIComponent(displayName)}`;
}

export function attachmentDownloadUrl(
  sessionId: string,
  blobRef: string,
  displayName?: string,
): string {
  const filename = blobRef.replace(/^attachments\//u, "");
  const params = new URLSearchParams({ download: "1" });
  if (displayName !== undefined && displayName !== "") {
    params.set("name", displayName);
  }
  return `/api/attachments/${encodeURIComponent(sessionId)}/${encodeURIComponent(filename)}?${params.toString()}`;
}

export function revokePreview(a: ComposerAttachment): void {
  if (a.localPreviewUrl !== undefined) URL.revokeObjectURL(a.localPreviewUrl);
}
