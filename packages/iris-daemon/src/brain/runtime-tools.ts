import type { LlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  urlContextTool,
  webFetchTool,
  webSearchTool,
} from "@shepherdjerred/llm-runtime/web-search";
import { tool, type ToolSet } from "ai";
import {
  AttachFileInputSchema,
  executeAttachFile,
} from "#src/brain/attach-tool.ts";
import {
  BashToolInputSchema,
  PythonToolInputSchema,
  TypeScriptToolInputSchema,
  executeSandboxedBash,
  executeSandboxedPython,
  executeSandboxedTypeScript,
  runScriptArgv,
  type SessionToolContext,
} from "#src/brain/bash-tool.ts";
import type { InteractiveCoordinator } from "#src/brain/interactive/interactive-coordinator.ts";
import { createInteractiveRuntimeTools } from "#src/brain/interactive/interactive-tools.ts";
import type { TurnProviderConfig } from "#src/brain/provider-options.ts";
import type { ExecResult } from "#src/node/exec-process.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";

const PYTHON_DESCRIPTION =
  "Preferred for data analysis, math, JSON/CSV/HTML parsing, HTTP requests, dates, and scripts: run Python 3.14 via `uv` inside the Seatbelt sandbox on jobs (supports on-demand PyPI `packages`, PEP 723 headers, `timeoutMs`, and `detached: true`).";

const TYPESCRIPT_DESCRIPTION =
  "Preferred for typed scripting, JSON/API work, SQLite (`Bun.sqlite`), and file transforms: run TypeScript directly via `bun` inside the Seatbelt sandbox on jobs (supports `timeoutMs` and `detached: true`).";

const BASH_DESCRIPTION =
  "Run a short GNU bash 5 command (with GNU coreutils/sed/grep/find/tar/awk gnubin ahead of BSD tools) inside the Seatbelt sandbox on jobs for quick CLI calls (`msgs`, `cal`, `mail`, `contacts`, `facet`, `finance`, `iris-ask`, `iris-cred`, `iris-send`, `rg`, `fd`, `duckdb`, `jq`, `yq`, `sd`) and simple filesystem checks. Prefer `python` (`uv`) or `typescript` (`bun`) for non-trivial logic or pipelines.";

function formatDelegateOutput(execOut: ExecResult): {
  readonly exitCode: number;
  readonly output: string;
} {
  const combined = [
    execOut.stdout,
    execOut.stderr === "" ? "" : `\n[stderr]\n${execOut.stderr}`,
  ]
    .join("")
    .trim()
    .slice(0, 16_384);
  return { exitCode: execOut.exitCode, output: combined };
}

const ATTACH_FILE_DESCRIPTION =
  "Attach a local file (screenshot, image, MP4/WebM video, audio, PDF, CSV, standalone interactive .html visualizer, archive, etc., up to 100 MiB) directly into your chat reply so Jerred can view, interact with, play, or download it inline. Standalone .html files render live inside a zero-network sandboxed iframe.";

export type SessionRuntimeToolsContext = SessionToolContext & {
  readonly interactive?: InteractiveCoordinator | undefined;
};

export function createSessionRuntimeTools(
  ctx: SessionRuntimeToolsContext,
): ToolSet {
  const interactiveTools =
    ctx.interactive === undefined
      ? {}
      : createInteractiveRuntimeTools({ ctx, interactive: ctx.interactive });
  return {
    python: tool({
      description: PYTHON_DESCRIPTION,
      inputSchema: PythonToolInputSchema,
      execute: (args, options) =>
        executeSandboxedPython(ctx, args, options.toolCallId),
    }),
    typescript: tool({
      description: TYPESCRIPT_DESCRIPTION,
      inputSchema: TypeScriptToolInputSchema,
      execute: (args, options) =>
        executeSandboxedTypeScript(ctx, args, options.toolCallId),
    }),
    bash: tool({
      description: BASH_DESCRIPTION,
      inputSchema: BashToolInputSchema,
      execute: (args, options) =>
        executeSandboxedBash(ctx, args, options.toolCallId),
    }),
    attach_file: tool({
      description: ATTACH_FILE_DESCRIPTION,
      inputSchema: AttachFileInputSchema,
      execute: (args, options) =>
        executeAttachFile(ctx, args, options.toolCallId),
    }),
    ...interactiveTools,
  };
}

export function buildProviderWebTools(options: {
  readonly llm: LlmRuntime;
  readonly modelId: string;
  readonly providerConfig: TurnProviderConfig;
}): ToolSet {
  const { llm, modelId, providerConfig } = options;
  const webFetch = providerConfig.useWebFetch
    ? webFetchTool(llm, modelId, 5)
    : undefined;
  const urlContext = providerConfig.useUrlContext
    ? urlContextTool(llm, modelId)
    : undefined;
  return {
    ...(providerConfig.useWebSearch
      ? {
          web_search:
            providerConfig.webSearchLocation === undefined
              ? webSearchTool(llm, modelId, 5)
              : webSearchTool(llm, modelId, 5, {
                  userLocation: providerConfig.webSearchLocation,
                }),
        }
      : {}),
    ...(webFetch === undefined ? {} : { web_fetch: webFetch }),
    ...(urlContext === undefined ? {} : { url_context: urlContext }),
  };
}

export function createDelegateRuntimeTools(options: {
  readonly sessionId: string;
  readonly sessionDir?: string;
  readonly target: ExecutionTarget;
  readonly delegateDepth: number;
  readonly onToolCallLifecycle?: (
    callId: string,
    phase: "start" | "end",
  ) => void;
}): ToolSet {
  const sessionDirOpt =
    options.sessionDir === undefined ? {} : { sessionDir: options.sessionDir };
  const buildExecOpts = (
    toolCallId: string,
    args: {
      readonly cwd?: string | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ) => ({
    sessionId: options.sessionId,
    ...sessionDirOpt,
    toolCallId,
    ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
    timeoutMs: Math.min(180_000, args.timeoutMs ?? 60_000),
    delegateDepth: options.delegateDepth,
  });
  const runTracked = async (
    callId: string,
    run: () => Promise<ExecResult>,
  ): Promise<{ readonly exitCode: number; readonly output: string }> => {
    options.onToolCallLifecycle?.(callId, "start");
    try {
      return formatDelegateOutput(await run());
    } finally {
      options.onToolCallLifecycle?.(callId, "end");
    }
  };
  return {
    python: tool({
      description: PYTHON_DESCRIPTION,
      inputSchema: PythonToolInputSchema.omit({ detached: true }),
      execute: (args, { toolCallId }) =>
        runTracked(toolCallId, () =>
          runScriptArgv({
            target: options.target,
            kind: "python",
            code: args.code,
            ...(args.packages === undefined ? {} : { packages: args.packages }),
            ...buildExecOpts(toolCallId, args),
          }),
        ),
    }),
    typescript: tool({
      description: TYPESCRIPT_DESCRIPTION,
      inputSchema: TypeScriptToolInputSchema.omit({ detached: true }),
      execute: (args, { toolCallId }) =>
        runTracked(toolCallId, () =>
          runScriptArgv({
            target: options.target,
            kind: "typescript",
            code: args.code,
            ...buildExecOpts(toolCallId, args),
          }),
        ),
    }),
    bash: tool({
      description: BASH_DESCRIPTION,
      inputSchema: BashToolInputSchema.omit({ detached: true }),
      execute: (args, { toolCallId }) =>
        runTracked(toolCallId, () =>
          options.target.exec(args.command, buildExecOpts(toolCallId, args)),
        ),
    }),
  };
}
