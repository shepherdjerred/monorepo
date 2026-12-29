import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  appendToolCallEvent,
  appendToolResultEvent,
  type SessionToolContext,
} from "#src/brain/bash-tool.ts";
import {
  MAX_AGENT_ATTACHMENT_BYTES,
  baseMediaType,
  resolveSafeDiskFilePath,
} from "#src/server/attachments.ts";

export const AttachFileInputSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).max(160).optional(),
  caption: z.string().max(400).optional(),
});
export type AttachFileInput = z.infer<typeof AttachFileInputSchema>;

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function executeAttachFile(
  ctx: SessionToolContext,
  args: AttachFileInput,
  callId: string,
): Promise<{
  readonly ok: boolean;
  readonly error?: string;
  readonly name?: string;
  readonly mediaType?: string;
  readonly sizeBytes?: number;
  readonly blobRef?: string;
  readonly url?: string;
}> {
  const displayName = path.basename(args.name ?? args.path);
  await appendToolCallEvent({
    ctx,
    callId,
    toolName: "attach_file",
    summary: `Attached ${displayName}`,
    input: args,
  });

  const started = Date.now();
  const safe = path.isAbsolute(args.path)
    ? await resolveSafeDiskFilePath(
        ctx.config,
        ctx.config.workspaceDir,
        args.path,
        MAX_AGENT_ATTACHMENT_BYTES,
      )
    : ((await resolveSafeDiskFilePath(
        ctx.config,
        ctx.store.getSessionScratchDir(ctx.session.id),
        args.path,
        MAX_AGENT_ATTACHMENT_BYTES,
      )) ??
      (await resolveSafeDiskFilePath(
        ctx.config,
        ctx.config.workspaceDir,
        args.path,
        MAX_AGENT_ATTACHMENT_BYTES,
      )));
  if (safe === null) {
    const err = `File not found, unreadable, exceeds 100 MiB, or is inside a restricted directory: ${args.path}`;
    await appendToolResultEvent({
      ctx,
      callId,
      state: "output_error",
      preview: err,
      truncatedBytes: 0,
      exitCode: 1,
      errorText: err,
      durationMs: Date.now() - started,
    });
    return { ok: false, error: err };
  }

  const bytes = new Uint8Array(await readFile(safe.absPath));
  const saved = await ctx.store.writeAttachment(
    ctx.session.id,
    displayName,
    bytes,
  );
  const cleanMedia = baseMediaType(safe.mediaType);
  const filename = saved.blobRef.replace(/^attachments\//u, "");
  const url = `/api/attachments/${encodeURIComponent(ctx.session.id)}/${encodeURIComponent(filename)}`;

  await ctx.store.appendEvent({
    seq: ctx.store.nextSeq(ctx.session.id),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: ctx.session.id,
    streamId: ctx.streamId,
    timestamp: new Date().toISOString(),
    type: "file_attached",
    messageId: ctx.getMessageId(),
    partId: `file-${callId}`,
    blobRef: saved.blobRef,
    name: displayName,
    mediaType: cleanMedia,
    sizeBytes: saved.sizeBytes,
    ...(args.caption === undefined ? {} : { caption: args.caption }),
  });

  const preview = `Attached ${displayName} (${cleanMedia}, ${formatBytesShort(saved.sizeBytes)})`;
  await appendToolResultEvent({
    ctx,
    callId,
    state: "output_available",
    preview,
    truncatedBytes: 0,
    exitCode: 0,
    durationMs: Date.now() - started,
  });

  return {
    ok: true,
    name: displayName,
    mediaType: cleanMedia,
    sizeBytes: saved.sizeBytes,
    blobRef: saved.blobRef,
    url,
  };
}
