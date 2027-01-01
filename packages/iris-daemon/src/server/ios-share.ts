import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { AttachmentInput } from "@shepherdjerred/iris-protocol/sessions";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  isAllowedUserUploadType,
  MAX_USER_UPLOAD_BYTES,
  uploadMediaType,
} from "#src/server/attachments.ts";
import {
  type IrisRouterContext,
  updateTopicMetaOnSend,
} from "#src/server/router-helpers.ts";
import {
  checkShareDestination,
  sendSessionMessage,
} from "#src/server/send-message.ts";

export const MAX_SHARE_BYTES = 100 * 1024 * 1024;
const Share = z.object({
  shareId: z.uuid().toLowerCase(),
  destination: z.string().min(1).max(256),
  text: z.string().refine((text) => Buffer.byteLength(text) <= 1024 * 1024),
  steerStreamId: z.string().min(1).max(256).nullable(),
  files: z.array(z.file()),
});
type ShareInput = z.infer<typeof Share>;

function parseShare(form: FormData): ShareInput {
  const parsed = Share.safeParse({
    shareId: form.get("shareId"),
    destination: form.get("destination"),
    text: form.get("text"),
    steerStreamId: form.get("steerStreamId"),
    files: form.getAll("files"),
  });
  if (
    !parsed.success ||
    (parsed.data.text.trim() === "" && parsed.data.files.length === 0) ||
    (parsed.data.destination === "new" && parsed.data.steerStreamId !== null)
  ) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid share." });
  }
  let size = 0;
  for (const file of parsed.data.files) {
    size += file.size;
    if (
      file.size === 0 ||
      file.size > MAX_USER_UPLOAD_BYTES ||
      size > MAX_SHARE_BYTES
    ) {
      throw new TRPCError({
        code: "PAYLOAD_TOO_LARGE",
        message: "Send nonempty files up to 50 MiB each and 100 MiB total.",
      });
    }
    if (!isAllowedUserUploadType(uploadMediaType(file))) {
      throw new TRPCError({
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported file type.",
      });
    }
  }
  return parsed.data;
}

async function shareDigest(input: ShareInput): Promise<string> {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([input.destination, input.text, input.steerStreamId]),
  );
  for (const file of input.files) {
    hash.update(JSON.stringify([file.name, file.type, file.size]));
    hash.update(new Uint8Array(await file.arrayBuffer()));
  }
  return hash.digest("hex");
}

async function uploadFiles(
  ctx: IrisRouterContext,
  sessionId: string,
  files: readonly File[],
  staged: string[],
): Promise<AttachmentInput[]> {
  const uploads: AttachmentInput[] = [];
  for (const file of files) {
    const name = file.name || "attachment.bin";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { blobRef, sizeBytes } = await ctx.store.writeAttachment(
      sessionId,
      name,
      bytes,
    );
    staged.push(ctx.store.resolveAttachmentPath(sessionId, blobRef));
    uploads.push({
      name,
      mediaType: uploadMediaType(file),
      blobRef,
      sizeBytes,
    });
  }
  return uploads;
}

function checkDigest(existing: string, requested: string): void {
  if (existing !== requested) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "That share ID was already used for a different request.",
    });
  }
}

// A restart can separate the durable user event from the turn start or the
// receipt. Resume only an unanswered tail message, never an older branch.
function recoverShare(
  ctx: IrisRouterContext,
  sessionId: string,
  input: ShareInput,
) {
  return ctx.runner.withTurnStart(sessionId, async (start) => {
    const { messages } = await ctx.store.loadSessionState(sessionId);
    const user = messages.find(
      (message) =>
        message.role === "user" &&
        message.source === "ios" &&
        message.clientTempId === input.shareId,
    );
    if (user === undefined) return false;
    if (messages.at(-1)?.id === user.id && input.steerStreamId === null) {
      const meta = checkShareDestination(ctx, sessionId, null);
      const session = await updateTopicMetaOnSend({
        store: ctx.store,
        meta,
        text: input.text,
        attachments: user.parts.filter((part) => part.type === "file"),
        now: user.createdAt,
        source: user.source,
      });
      await start({
        session,
        modelId: session.modelId,
        parentUserMessageId: user.id,
      });
    }
    return true;
  });
}

async function deliverShare(
  ctx: IrisRouterContext,
  share: ShareInput,
  digest: string,
): Promise<string> {
  const { store } = ctx;
  const { shareId, destination, steerStreamId } = share;
  const previous = store.ios.getShare(shareId);
  let sessionId = destination;
  if (previous === null) {
    if (destination === "new") {
      const topic = await store.createTopic({
        title: "New Chat",
        modelId: ctx.config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      sessionId = topic.id;
    }
    store.ios.reserveShare(shareId, digest, sessionId);
  } else {
    checkDigest(previous.digest, digest);
    sessionId = previous.sessionId;
    if (previous.accepted === 1) return sessionId;
    if (await recoverShare(ctx, sessionId, share)) {
      store.ios.acceptShare(shareId);
      return sessionId;
    }
  }
  const staged: string[] = [];
  let submitting = false;
  try {
    // File writes can be lengthy. Let other sends proceed, then check the
    // selected stream again inside the runner's per-session critical section.
    checkShareDestination(ctx, sessionId, steerStreamId);
    const attachments = await uploadFiles(ctx, sessionId, share.files, staged);
    submitting = true;
    await sendSessionMessage(
      ctx,
      {
        sessionId,
        text: share.text,
        source: "ios",
        clientTempId: shareId,
        steer: steerStreamId !== null,
        attachments,
      },
      steerStreamId,
    );
    store.ios.acceptShare(shareId);
    return sessionId;
  } catch (error) {
    const rejected =
      error instanceof TRPCError &&
      (error.code === "NOT_FOUND" || error.code === "CONFLICT");
    if (rejected) {
      // No message was sent. The extension can choose a new destination.
      store.ios.releaseShare(shareId);
    }
    if (!submitting || rejected) {
      await Promise.all(staged.map((file) => rm(file, { force: true })));
    }
    throw error;
  }
}

export function createShareHandler(ctx: IrisRouterContext) {
  const sending = new Map<
    string,
    { digest: string; result: Promise<string> }
  >();
  return async (form: FormData): Promise<string> => {
    const input = parseShare(form);
    const digest = await shareDigest(input);
    const current = sending.get(input.shareId);
    if (current !== undefined) {
      checkDigest(current.digest, digest);
      return current.result;
    }
    const result = deliverShare(ctx, input, digest);
    sending.set(input.shareId, { digest, result });
    try {
      return await result;
    } finally {
      sending.delete(input.shareId);
    }
  };
}
