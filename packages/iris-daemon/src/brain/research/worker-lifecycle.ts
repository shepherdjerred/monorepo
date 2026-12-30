import type { ResearchWorkerState } from "@shepherdjerred/iris-protocol/interactive";
import {
  validateScratchOutRelativePath,
  validateWorkerOutFilePath,
  writeWorkerOutFile,
} from "#src/brain/research/research-config.ts";

const OUT_FILE_PREVIEW_CHARS = 600;

export function deriveWorkerLabel(
  label: string | undefined,
  prompt: string,
): string {
  const trimmedLabel = label?.trim();
  if (trimmedLabel !== undefined && trimmedLabel !== "") {
    return trimmedLabel.slice(0, 120);
  }
  const fallback = prompt.replaceAll(/\s+/gu, " ").trim().slice(0, 72);
  return fallback === "" ? "Research worker" : fallback;
}

export function countStepSources(step: {
  readonly sources?: readonly unknown[] | undefined;
  readonly toolCalls?: readonly { readonly toolName: string }[] | undefined;
}): number {
  const direct = step.sources?.length ?? 0;
  if (direct > 0) return direct;
  let webCalls = 0;
  for (const call of step.toolCalls ?? []) {
    const name = call.toolName.toLowerCase();
    if (
      name.includes("web_search") ||
      name.includes("web_fetch") ||
      name.includes("url_context") ||
      name.includes("google_search")
    ) {
      webCalls += 1;
    }
  }
  return webCalls;
}

export function formatOutFileSummary(
  relativePath: string,
  bytesWritten: number,
  sourcesCount: number,
  content: string,
): string {
  const preview = content.slice(0, OUT_FILE_PREVIEW_CHARS);
  return `Wrote ${String(bytesWritten)} bytes (${String(sourcesCount)} sources) to scratch/${relativePath}\n\n${preview}`;
}

export async function prevalidateOutFile(
  sessionDir: string | undefined,
  outFile: string | undefined,
): Promise<
  | { readonly ok: true; readonly normalizedOutFile: string | undefined }
  | { readonly ok: false; readonly error: string }
> {
  if (outFile === undefined) {
    return { ok: true, normalizedOutFile: undefined };
  }
  try {
    if (sessionDir === undefined) {
      return {
        ok: true,
        normalizedOutFile: validateScratchOutRelativePath(outFile),
      };
    }
    const validated = await validateWorkerOutFilePath(sessionDir, outFile);
    return { ok: true, normalizedOutFile: validated.normalizedRel };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid --out-file path",
    };
  }
}

export async function resolveFinalOutputText(options: {
  readonly sessionDir: string | undefined;
  readonly outFile: string | undefined;
  readonly rawText: string;
  readonly sourcesCount: number;
}): Promise<string> {
  if (options.outFile === undefined || options.sessionDir === undefined) {
    return options.rawText;
  }
  const written = await writeWorkerOutFile(
    options.sessionDir,
    options.outFile,
    options.rawText,
  );
  return formatOutFileSummary(
    written.relativePath,
    written.bytesWritten,
    options.sourcesCount,
    options.rawText,
  );
}

export type WorkerTracker = ReturnType<typeof createWorkerTracker>;

export function createWorkerTracker(options: {
  readonly label?: string | undefined;
  readonly prompt: string;
  readonly modelId: string;
  readonly outFile: string | undefined;
  readonly onWorkerProgress?:
    | ((worker: ResearchWorkerState) => Promise<void> | void)
    | undefined;
}) {
  const workerId = `rw-${crypto.randomUUID().slice(0, 8)}`;
  const label = deriveWorkerLabel(options.label, options.prompt);
  const startedAt = new Date().toISOString();
  const counts = { steps: 0, sourcesCount: 0, inputTokens: 0, outputTokens: 0 };

  const snapshot = (
    status: ResearchWorkerState["status"],
    extra?: { readonly finishedAt?: string; readonly error?: string },
  ): ResearchWorkerState => ({
    id: workerId,
    label,
    modelId: options.modelId,
    status,
    ...(options.outFile === undefined ? {} : { outFile: options.outFile }),
    steps: counts.steps,
    sourcesCount: counts.sourcesCount,
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    startedAt,
    ...(extra?.finishedAt === undefined
      ? {}
      : { finishedAt: extra.finishedAt }),
    ...(extra?.error === undefined ? {} : { error: extra.error.slice(0, 500) }),
  });

  return {
    counts,
    emit: async (
      status: ResearchWorkerState["status"],
      extra?: { readonly finishedAt?: string; readonly error?: string },
    ): Promise<void> => {
      await options.onWorkerProgress?.(snapshot(status, extra));
    },
  };
}
