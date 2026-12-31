import { readFile } from "node:fs/promises";
import path from "node:path";
import { getModel } from "@shepherdjerred/llm-models";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { convertHeicToJpeg, isHeicPath } from "#src/node/heic.ts";
import { resolveSafeDiskFilePath } from "#src/server/attachments.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_FILE_BYTES = 18 * 1024 * 1024;

export const ALLOWED_IMAGE_EXTS: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const ALLOWED_MULTIMODAL_FILE_EXTS: Readonly<
  Record<
    string,
    { readonly mediaType: string; readonly modality: "pdf" | "audio" | "video" }
  >
> = {
  ".pdf": { mediaType: "application/pdf", modality: "pdf" },
  ".mp3": { mediaType: "audio/mpeg", modality: "audio" },
  ".wav": { mediaType: "audio/wav", modality: "audio" },
  ".ogg": { mediaType: "audio/ogg", modality: "audio" },
  ".m4a": { mediaType: "audio/mp4", modality: "audio" },
  ".flac": { mediaType: "audio/flac", modality: "audio" },
  ".mp4": { mediaType: "video/mp4", modality: "video" },
  ".webm": { mediaType: "video/webm", modality: "video" },
  ".mov": { mediaType: "video/quicktime", modality: "video" },
};

export type UserModelPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "file";
      readonly data: Uint8Array;
      readonly mediaType: string;
    };

type AttachmentRule = { readonly mediaType: string; readonly maxBytes: number };

/** How to send a file to this model, or null when the model cannot read it. */
function attachmentRule(
  rawPath: string,
  modelId: string | undefined,
): AttachmentRule | null {
  if (isHeicPath(rawPath))
    return { mediaType: "image/jpeg", maxBytes: MAX_IMAGE_BYTES };
  const ext = path.extname(rawPath).toLowerCase();
  const image = ALLOWED_IMAGE_EXTS[ext];
  if (image !== undefined)
    return { mediaType: image, maxBytes: MAX_IMAGE_BYTES };
  const multi = ALLOWED_MULTIMODAL_FILE_EXTS[ext];
  if (multi === undefined) return null;
  const accepted =
    modelId === undefined
      ? []
      : (getModel(modelId)?.capabilities.inputModalities ?? []);
  if (multi.modality !== "pdf" && !accepted.includes(multi.modality))
    return null;
  return { mediaType: multi.mediaType, maxBytes: MAX_MEDIA_FILE_BYTES };
}

/** Read an attachment for the model, or null when it cannot be sent. */
export async function loadAttachmentPart(
  cfg: IrisDaemonConfig,
  dir: string,
  rawPath: string,
  modelId: string | undefined,
): Promise<UserModelPart | null> {
  const rule = attachmentRule(rawPath, modelId);
  if (rule === null) return null;
  const { mediaType, maxBytes } = rule;
  const safe = await resolveSafeDiskFilePath(cfg, dir, rawPath, maxBytes);
  const heic = isHeicPath(rawPath);
  const readable =
    safe !== null && heic
      ? await convertHeicToJpeg({
          irisHome: cfg.irisHome,
          filePath: safe.absPath,
        })
      : (safe?.absPath ?? null);
  if (readable !== null) {
    const data = new Uint8Array(await readFile(readable));
    return { type: "file", data, mediaType };
  }
  if (!heic) return null;
  const text = `[The photo ${path.basename(rawPath)} could not be converted, so you cannot see it. Tell the user.]`;
  return { type: "text", text };
}
