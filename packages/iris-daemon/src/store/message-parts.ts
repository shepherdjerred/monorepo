import type { MessagePart } from "@shepherdjerred/iris-protocol/messages";
import type { AttachmentInput } from "@shepherdjerred/iris-protocol/sessions";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export async function buildUserMessageParts(input: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly userMsgId: string;
  readonly text: string;
  readonly attachments: readonly AttachmentInput[];
}): Promise<MessagePart[]> {
  const parts: MessagePart[] = [];
  if (input.text.trim() !== "") {
    parts.push({
      type: "text",
      partId: `txt-${input.userMsgId}`,
      text: input.text,
      state: "done",
    });
  }
  for (let i = 0; i < input.attachments.length; i += 1) {
    const att = input.attachments[i];
    if (att === undefined) continue;
    let blobRef = att.blobRef;
    let sizeBytes = att.sizeBytes ?? 0;
    if (blobRef === undefined && att.dataBase64 !== undefined) {
      const saved = await input.store.writeAttachment(
        input.sessionId,
        att.name,
        new Uint8Array(Buffer.from(att.dataBase64, "base64")),
      );
      blobRef = saved.blobRef;
      sizeBytes = saved.sizeBytes;
    }
    if (blobRef !== undefined) {
      parts.push({
        type: "file",
        partId: `file-${input.userMsgId}-${String(i)}`,
        name: att.name,
        mediaType: att.mediaType,
        blobRef,
        sizeBytes,
      });
    }
  }
  return parts;
}
