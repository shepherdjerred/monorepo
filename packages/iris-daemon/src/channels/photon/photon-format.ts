import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type {
  FilePart,
  IrisMessage,
} from "@shepherdjerred/iris-protocol/messages";
import type { Content } from "@spectrum-ts/core";

export const MAX_PHOTON_INBOUND_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_IMESSAGE_CHUNK_CHARS = 3500;

export type InboundPhotonMedia = {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number | undefined;
  readonly read: () => Promise<Buffer>;
};

export type ExtractedInboundContent = {
  readonly text: string;
  readonly media: readonly InboundPhotonMedia[];
};

function collectContent(
  content: Content,
  textParts: string[],
  media: InboundPhotonMedia[],
): void {
  if (content.type === "text") {
    const trimmed = content.text.trim();
    if (trimmed !== "") textParts.push(trimmed);
    return;
  }
  if (content.type === "attachment") {
    media.push({
      name: content.name || "attachment.bin",
      mimeType: content.mimeType || "application/octet-stream",
      size: content.size,
      read: () => content.read(),
    });
    return;
  }
  if (content.type === "voice") {
    media.push({
      name: content.name ?? "voice-note.m4a",
      mimeType: content.mimeType || "audio/mp4",
      size: content.size,
      read: () => content.read(),
    });
    return;
  }
  if (content.type === "reply") {
    collectContent(content.content, textParts, media);
    return;
  }
  if (content.type === "group") {
    for (const item of content.items) {
      collectContent(item.content, textParts, media);
    }
  }
}

export function extractInboundPhotonContent(
  content: Content,
): ExtractedInboundContent {
  const textParts: string[] = [];
  const media: InboundPhotonMedia[] = [];
  collectContent(content, textParts, media);
  return {
    text: textParts.join("\n").trim(),
    media,
  };
}

function sessionWebUrl(irisPublicUrl: string, sessionId: string): string {
  const base = irisPublicUrl.replace(/\/+$/u, "");
  return sessionId === "home" ? `${base}/` : `${base}/c/${sessionId}`;
}

export function splitImessageChunks(
  fullText: string,
  maxChars = MAX_IMESSAGE_CHUNK_CHARS,
): readonly string[] {
  const trimmed = fullText.trim();
  if (trimmed === "") return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf("\n\n", maxChars);
    if (splitAt < maxChars / 3) {
      splitAt = remaining.lastIndexOf("\n", maxChars);
    }
    if (splitAt < maxChars / 3) {
      splitAt = maxChars;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining !== "") chunks.push(remaining);
  return chunks;
}

export function formatAssistantMessageForImessage(
  msg: IrisMessage,
  irisPublicUrl: string,
): {
  readonly chunks: readonly string[];
  readonly attachments: readonly FilePart[];
} {
  const segments: string[] = [];
  const attachments: FilePart[] = [];
  const chatUrl = sessionWebUrl(irisPublicUrl, msg.sessionId);

  for (const part of msg.parts) {
    switch (part.type) {
      case "text": {
        const trimmed = part.text.trim();
        if (trimmed !== "") segments.push(trimmed);
        break;
      }
      case "ui_widget": {
        const fallback = part.fallbackMarkdown.trim();
        segments.push(
          fallback === ""
            ? `Interactive card ready — open in Iris: ${chatUrl}`
            : `${fallback}\n\nOpen in Iris: ${chatUrl}`,
        );
        break;
      }
      case "file": {
        attachments.push(part);
        break;
      }
      case "reasoning":
      case "source_url":
      case "step_start":
      case "tool":
        break;
    }
  }

  const combined = segments.join("\n\n").trim();
  return {
    chunks: splitImessageChunks(combined),
    attachments,
  };
}

export function formatApprovalPingForImessage(
  event: Extract<StreamEvent, { type: "approval_requested" }>,
  irisPublicUrl: string,
): string {
  const url =
    event.externalApprovalUrl ?? sessionWebUrl(irisPublicUrl, event.sessionId);
  const label =
    event.externalApprovalUrl === undefined
      ? "Approval needed"
      : "Passkey approval needed";
  return `${label}: ${event.summary}\n${url}`;
}
