import { z } from "zod";
import { readBoundedBytes } from "./diagnostics-s3.ts";
import type { StepLogObservation } from "./types.ts";
import {
  requestSignal,
  type WoodpeckerAuditConfig,
  type WoodpeckerDetail,
  type WoodpeckerRequestContext,
} from "./woodpecker.ts";

const PER_REQUEST_TIMEOUT_MS = 15_000;
const MAX_LOG_PIPELINES = 15;
const MAX_LOG_STEPS = 60;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const OVERSIZED_LOG_LINE_FLOOR = 6000;

const WoodpeckerLogEntrySchema = z.object({
  line: z.number().int().nonnegative().default(0),
  data: z.string().nullable().default(null),
});

export type LogTarget = {
  readonly pipeline: number;
  readonly pipelineUrl: string;
  readonly workflow: string;
  readonly stepId: number;
  readonly stepName: string;
};

/** Counts decoded log lines from a Woodpecker `/logs/:pipeline/:stepId` JSON array. */
export function countWoodpeckerLogLines(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const entries = z.array(WoodpeckerLogEntrySchema).parse(raw);
  let decodedLines = 0;
  for (const entry of entries) {
    if (entry.data === null || entry.data === "") {
      decodedLines += 1;
      continue;
    }
    const text = Buffer.from(entry.data, "base64").toString("utf8");
    const split = text.split(/\r?\n/u);
    if (split.length > 1 && split.at(-1) === "") {
      split.pop();
    }
    decodedLines += Math.max(1, split.length);
  }
  return Math.max(entries.length, decodedLines);
}

function pipelineLogTargets(
  config: WoodpeckerAuditConfig,
  pipeline: WoodpeckerDetail,
): LogTarget[] {
  const baseUrl = new URL(
    `/repos/${String(config.repoId)}/pipeline/${String(pipeline.number)}`,
    config.baseUrl,
  ).toString();
  const targets: LogTarget[] = [];
  for (const workflow of pipeline.workflows ?? []) {
    for (const step of workflow.children ?? []) {
      if (step.type !== "commands" || step.name === "clone") continue;
      const stepSegment = String(step.pid > 0 ? step.pid : step.id);
      targets.push({
        pipeline: pipeline.number,
        pipelineUrl: `${baseUrl}/${stepSegment}`,
        workflow: workflow.name,
        stepId: step.id,
        stepName: step.name,
      });
    }
  }
  return targets;
}

export function selectLogTargets(
  config: WoodpeckerAuditConfig,
  details: readonly WoodpeckerDetail[],
): LogTarget[] {
  const newest = details
    .toSorted((left, right) => right.number - left.number)
    .slice(0, MAX_LOG_PIPELINES);
  return newest
    .flatMap((pipeline) => pipelineLogTargets(config, pipeline))
    .slice(0, MAX_LOG_STEPS);
}

export async function fetchStepLogCount(
  ctx: WoodpeckerRequestContext,
  target: LogTarget,
): Promise<StepLogObservation> {
  const reqSignal = requestSignal(ctx.signal, PER_REQUEST_TIMEOUT_MS);
  const response = await ctx.fetchImpl(
    new URL(
      `/api/repos/${String(ctx.config.repoId)}/logs/${String(target.pipeline)}/${String(target.stepId)}`,
      ctx.config.baseUrl,
    ),
    {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${ctx.config.token}`,
      },
      redirect: "error",
      signal: reqSignal,
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      `Woodpecker step log ${String(target.pipeline)}/${String(target.stepId)} returned HTTP ${String(response.status)}`,
    );
  }
  if (response.body === null) {
    return {
      pipeline: target.pipeline,
      pipelineUrl: target.pipelineUrl,
      workflow: target.workflow,
      stepName: target.stepName,
      lineCount: 0,
    };
  }
  const { bytes, exceeded } = await readBoundedBytes(
    response.body,
    MAX_LOG_BYTES,
    reqSignal,
  );
  const lineCount = exceeded
    ? OVERSIZED_LOG_LINE_FLOOR
    : countWoodpeckerLogLines(JSON.parse(new TextDecoder().decode(bytes)));
  return {
    pipeline: target.pipeline,
    pipelineUrl: target.pipelineUrl,
    workflow: target.workflow,
    stepName: target.stepName,
    lineCount,
  };
}
