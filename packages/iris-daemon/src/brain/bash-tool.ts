import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { z } from "zod";
import {
  resolveToolTitle,
  summarizeBashCommand,
  summarizeScriptCode,
} from "#src/brain/prompt-builder.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ExecResult } from "#src/node/exec-process.ts";
import {
  scriptTmpDir,
  type ExecOptions,
  type ExecutionTarget,
} from "#src/node/seatbelt-target.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const INLINE_PREVIEW_CAP = 16_384;

const TimeoutMsSchema = z.number().int().min(1000).max(600_000).optional();
const ToolTitleSchema = z
  .string()
  .max(120)
  .describe(
    "Brief 2-6 word human-readable title describing what this step does (e.g. 'Start browser session', 'Search Finance transactions', 'Check recent emails'). Shown in the chat timeline instead of raw code.",
  );

export const BashToolInputSchema = z.object({
  title: ToolTitleSchema,
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: TimeoutMsSchema,
  detached: z.boolean().optional(),
});
export type BashToolInput = z.infer<typeof BashToolInputSchema>;

export const PythonToolInputSchema = z.object({
  title: ToolTitleSchema,
  code: z.string().min(1),
  packages: z.array(z.string().min(1).max(120)).max(20).optional(),
  cwd: z.string().optional(),
  timeoutMs: TimeoutMsSchema,
  detached: z.boolean().optional(),
});
export type PythonToolInput = z.infer<typeof PythonToolInputSchema>;

export const TypeScriptToolInputSchema = z.object({
  title: ToolTitleSchema,
  code: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: TimeoutMsSchema,
  detached: z.boolean().optional(),
});
export type TypeScriptToolInput = z.infer<typeof TypeScriptToolInputSchema>;

export type SessionToolContext = {
  readonly config: IrisDaemonConfig;
  readonly session: SessionMeta;
  readonly streamId: string;
  readonly getMessageId: () => string;
  readonly signal: AbortSignal;
  readonly store: FileSqliteSessionStore;
  readonly target: ExecutionTarget;
};

export async function runScriptArgv(
  options: ExecOptions & {
    readonly target: ExecutionTarget;
    readonly kind: "python" | "typescript";
    readonly code: string;
    readonly packages?: readonly string[];
    readonly scriptDirForDetached?: string;
  },
): Promise<ExecResult> {
  const ext = options.kind === "python" ? ".py" : ".ts";
  const safeId = options.toolCallId.replaceAll(/[^\w-]/gu, "_");
  const isDetached =
    options.detached === true && options.detachedLogPath !== undefined;
  const scriptPath =
    isDetached && options.scriptDirForDetached !== undefined
      ? path.join(options.scriptDirForDetached, `bg-${safeId}${ext}`)
      : path.join(
          scriptTmpDir(options.target),
          `iris-${options.kind}-${crypto.randomUUID().slice(0, 8)}${ext}`,
        );

  await mkdir(path.dirname(scriptPath), { recursive: true });
  await writeFile(scriptPath, options.code, "utf8");
  const argv =
    options.kind === "python"
      ? [
          "/usr/bin/env",
          "uv",
          "run",
          "--no-project",
          ...(options.packages ?? []).flatMap((pkg) => ["--with", pkg]),
          scriptPath,
        ]
      : ["/usr/bin/env", "bun", "run", scriptPath];

  try {
    return await options.target.execArgv(argv, {
      sessionId: options.sessionId,
      ...(options.sessionDir === undefined
        ? {}
        : { sessionDir: options.sessionDir }),
      toolCallId: options.toolCallId,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
      ...(isDetached
        ? { detached: true, detachedLogPath: options.detachedLogPath }
        : {}),
      ...(options.delegateDepth === undefined
        ? {}
        : { delegateDepth: options.delegateDepth }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.onChunk === undefined ? {} : { onChunk: options.onChunk }),
    });
  } finally {
    if (!isDetached) {
      await unlink(scriptPath).catch(() => {
        // Ignore cleanup failures for temporary script files
      });
    }
  }
}

function buildToolEventBase(ctx: SessionToolContext) {
  return {
    seq: ctx.store.nextSeq(ctx.session.id),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: ctx.session.id,
    streamId: ctx.streamId,
    timestamp: new Date().toISOString(),
    messageId: ctx.getMessageId(),
  };
}

export async function appendToolCallEvent(options: {
  readonly ctx: SessionToolContext;
  readonly callId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly input: Record<string, unknown>;
}): Promise<void> {
  await options.ctx.store.appendEvent({
    ...buildToolEventBase(options.ctx),
    type: "tool_call",
    partId: `tool-${options.callId}`,
    toolCallId: options.callId,
    toolName: options.toolName,
    summary: options.summary,
    input: options.input,
  });
}

export async function appendToolResultEvent(options: {
  readonly ctx: SessionToolContext;
  readonly callId: string;
  readonly state: "output_available" | "output_error" | "output_denied";
  readonly preview: string;
  readonly outputBlobRef?: string;
  readonly truncatedBytes: number;
  readonly exitCode: number;
  readonly errorText?: string;
  readonly durationMs: number;
}): Promise<void> {
  await options.ctx.store.appendEvent({
    ...buildToolEventBase(options.ctx),
    type: "tool_result",
    toolCallId: options.callId,
    state: options.state,
    preview: options.preview,
    ...(options.outputBlobRef === undefined
      ? {}
      : { outputBlobRef: options.outputBlobRef }),
    truncatedBytes: options.truncatedBytes,
    exitCode: options.exitCode,
    ...(options.errorText === undefined
      ? {}
      : { uiErrorText: options.errorText, modelErrorText: options.errorText }),
    durationMs: options.durationMs,
  });
}

async function executeLoggedTool(options: {
  readonly ctx: SessionToolContext;
  readonly toolName: string;
  readonly summary: string;
  readonly rawInput: Record<string, unknown>;
  readonly callId: string;
  readonly detached?: boolean;
  readonly run: (
    onChunk: (stream: "stdout" | "stderr", chunk: string) => void,
    detachedLogPath: string | undefined,
  ) => Promise<ExecResult>;
}): Promise<{ readonly exitCode: number; readonly output: string }> {
  const { ctx, callId } = options;
  await appendToolCallEvent({
    ctx,
    callId,
    toolName: options.toolName,
    summary: options.summary,
    input: options.rawInput,
  });

  const detachedLogPath =
    options.detached === true
      ? path.join(
          ctx.store.getSessionDir(ctx.session.id),
          "outputs",
          `bg-${callId.replaceAll(/[^\w-]/gu, "_")}.log`,
        )
      : undefined;

  const execResult = await options.run((stream, chunk) => {
    void ctx.store.appendEvent({
      seq: Math.max(1, ctx.store.getSession(ctx.session.id)?.lastSeq ?? 1),
      eventId: `live-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: ctx.session.id,
      streamId: ctx.streamId,
      timestamp: new Date().toISOString(),
      type: "tool_live_chunk",
      messageId: ctx.getMessageId(),
      toolCallId: callId,
      stream,
      chunk,
      transient: true,
    });
  }, detachedLogPath);

  const combined = [
    execResult.stdout,
    execResult.stderr === "" ? "" : `\n[stderr]\n${execResult.stderr}`,
  ]
    .join("")
    .trim();

  let preview = combined;
  let outputBlobRef: string | undefined;
  let truncatedBytes = 0;

  if (combined.length > INLINE_PREVIEW_CAP) {
    outputBlobRef = await ctx.store.writeOutputBlob(
      ctx.session.id,
      callId,
      combined,
    );
    preview = combined.slice(0, INLINE_PREVIEW_CAP);
    truncatedBytes = combined.length - INLINE_PREVIEW_CAP;
  }

  const isError = execResult.exitCode !== 0 || execResult.timedOut;
  const modelErr = execResult.timedOut
    ? "Command timed out"
    : isError
      ? `Exited with code ${String(execResult.exitCode)}`
      : undefined;

  await appendToolResultEvent({
    ctx,
    callId,
    state: isError ? "output_error" : "output_available",
    preview,
    ...(outputBlobRef === undefined ? {} : { outputBlobRef }),
    truncatedBytes,
    exitCode: execResult.exitCode,
    ...(modelErr === undefined ? {} : { errorText: modelErr }),
    durationMs: execResult.durationMs,
  });

  return {
    exitCode: execResult.exitCode,
    output:
      outputBlobRef === undefined
        ? preview
        : `${preview}\n\n[Truncated ${String(truncatedBytes)} chars; full log saved at ${outputBlobRef}]`,
  };
}

function buildSharedExecOpts(opts: {
  readonly ctx: SessionToolContext;
  readonly callId: string;
  readonly cwd?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly onChunk: (stream: "stdout" | "stderr", chunk: string) => void;
  readonly detachedLogPath: string | undefined;
}) {
  return {
    sessionId: opts.ctx.session.id,
    sessionDir: opts.ctx.store.getSessionDir(opts.ctx.session.id),
    toolCallId: opts.callId,
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    ...(opts.detachedLogPath === undefined
      ? {}
      : { detached: true, detachedLogPath: opts.detachedLogPath }),
    signal: opts.ctx.signal,
    onChunk: opts.onChunk,
  };
}

export function executeSandboxedBash(
  ctx: SessionToolContext,
  args: BashToolInput,
  callId: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  // Give approval-gated CLIs a full window while waiting for operator approval.
  const effectiveTimeoutMs =
    /\b(?:iris-approve|iris-vault|iris-send|iris-obsidian|iris-cred)\b|\btoolkit\s+tracker\b|\b(?:toolkit\s+)?(?:mc|discord|ha|storm-forum)\b/u.test(
      args.command,
    )
      ? Math.max(args.timeoutMs ?? 0, 630_000)
      : args.timeoutMs;
  return executeLoggedTool({
    ctx,
    toolName: "bash",
    summary: resolveToolTitle(args.title, summarizeBashCommand(args.command)),
    rawInput: args,
    callId,
    ...(args.detached === undefined ? {} : { detached: args.detached }),
    run: (onChunk, detachedLogPath) =>
      ctx.target.exec(
        args.command,
        buildSharedExecOpts({
          ctx,
          callId,
          cwd: args.cwd,
          timeoutMs: effectiveTimeoutMs,
          onChunk,
          detachedLogPath,
        }),
      ),
  });
}

function executeSandboxedScript(
  ctx: SessionToolContext,
  kind: "python" | "typescript",
  args: {
    readonly title: string;
    readonly code: string;
    readonly packages?: readonly string[] | undefined;
    readonly cwd?: string | undefined;
    readonly timeoutMs?: number | undefined;
    readonly detached?: boolean | undefined;
  },
  callId: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  const label = kind === "python" ? "Python (uv)" : "TypeScript (bun)";
  return executeLoggedTool({
    ctx,
    toolName: kind,
    summary: resolveToolTitle(
      args.title,
      summarizeScriptCode(label, args.code, args.packages),
    ),
    rawInput: args,
    callId,
    ...(args.detached === undefined ? {} : { detached: args.detached }),
    run: (onChunk, detachedLogPath) =>
      runScriptArgv({
        target: ctx.target,
        kind,
        code: args.code,
        ...(args.packages === undefined ? {} : { packages: args.packages }),
        scriptDirForDetached: path.join(
          ctx.store.getSessionDir(ctx.session.id),
          "outputs",
        ),
        ...buildSharedExecOpts({
          ctx,
          callId,
          cwd: args.cwd,
          timeoutMs: args.timeoutMs,
          onChunk,
          detachedLogPath,
        }),
      }),
  });
}

export function executeSandboxedPython(
  ctx: SessionToolContext,
  args: PythonToolInput,
  callId: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  return executeSandboxedScript(ctx, "python", args, callId);
}

export function executeSandboxedTypeScript(
  ctx: SessionToolContext,
  args: TypeScriptToolInput,
  callId: string,
): Promise<{ readonly exitCode: number; readonly output: string }> {
  return executeSandboxedScript(ctx, "typescript", args, callId);
}
