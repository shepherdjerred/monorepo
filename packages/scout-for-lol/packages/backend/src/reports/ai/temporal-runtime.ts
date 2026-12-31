import {
  REPORT_AI_TIMEOUT_MS,
  ReportAiStreamEventSchema,
  type DiscordAccountId,
  type ReportAiEditRequest,
  type ReportAiStreamEvent,
} from "@scout-for-lol/data";
import type { InteractiveOutcome } from "@scout-for-lol/temporal";
import { prisma } from "#src/database/index.ts";
import configuration from "#src/configuration.ts";
import { createSseStream } from "#src/http/sse.ts";
import { currentScoutTemporalSupervisor } from "#src/temporal/runtime.ts";
import { startScoutInteractiveRun } from "#src/temporal/starts.ts";
import {
  durableReportAiQuotaStatus,
  type ReportAiRateLimitIdentity,
} from "#src/temporal/durable-quota.ts";
import {
  createReportAiProgressBuffer,
  type ReportAiProgressDatabase,
} from "#src/reports/ai/progress-buffer.ts";
import { streamReportQueryAgent } from "#src/reports/ai/report-query-agent.ts";
import { requestStopSignal } from "@scout-for-lol/temporal/signals";
import { scoutInteractiveWorkflowId } from "@scout-for-lol/temporal";
import {
  scoutReportAiActiveRuns,
  scoutReportAiRunDurationSeconds,
  scoutReportAiRunsTotal,
} from "#src/metrics/reports/report-ai.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("report-ai-temporal-runtime");

type ActiveReportAiRuntime = {
  abortController: AbortController;
  execute: () => Promise<InteractiveOutcome>;
  flush: (database?: ReportAiProgressDatabase) => Promise<void>;
  partialLength: () => number;
  finish: (outcome: InteractiveOutcome) => void;
};

const activeRuns = new Map<string, ActiveReportAiRuntime>();

export function reportAiRuntime(
  runId: string,
): ActiveReportAiRuntime | undefined {
  return activeRuns.get(runId);
}

export function createTemporalReportAiResponse(input: {
  request: Request;
  runId: string;
  edit: ReportAiEditRequest;
  identity: ReportAiRateLimitIdentity;
  discordId: DiscordAccountId;
  exempt: boolean;
  corsHeaders: Record<string, string>;
}): Response {
  const sse = createSseStream<ReportAiStreamEvent>({
    headers: input.corsHeaders,
    parse: (event) => ReportAiStreamEventSchema.parse(event),
    onCancel: () => {
      void requestTemporalReportAiStop(input.runId);
    },
  });

  let finished = false;
  const startedAt = Date.now();
  scoutReportAiActiveRuns.inc();
  const progress = createReportAiProgressBuffer(input.runId, prisma);
  const emit = (event: ReportAiStreamEvent): void => {
    const parsed = progress.record(event);
    sse.writer.emit(parsed);
  };

  const abortController = new AbortController();
  const close = (): void => {
    sse.writer.finish({ type: "done" });
  };
  const abortFromRequest = (): void => {
    void requestTemporalReportAiStop(input.runId);
  };
  input.request.signal.addEventListener("abort", abortFromRequest, {
    once: true,
  });
  if (input.request.signal.aborted) abortFromRequest();
  const timeout = setTimeout(() => {
    void requestTemporalReportAiStop(input.runId);
  }, REPORT_AI_TIMEOUT_MS);

  const runtime: ActiveReportAiRuntime = {
    abortController,
    flush: (database) => progress.flush(database),
    partialLength: () => progress.partialLength(),
    execute: async () => {
      try {
        const draft = await streamReportQueryAgent({
          runId: input.runId,
          subject: { kind: "discord_user", id: input.discordId },
          input: input.edit,
          abortSignal: abortController.signal,
          emit,
        });
        const { quota } = await durableReportAiQuotaStatus(input.identity, {
          exempt: input.exempt,
        });
        emit({
          type: "final",
          draft,
          formattedQueryText: draft.queryText,
          quota,
        });
        await progress.flush();
        return {
          status: "completed",
          partialOutputAvailable: progress.partialLength() > 0,
        };
      } catch (error) {
        try {
          await progress.flush();
        } catch {
          // Preserve the primary execution error if flushing partial progress fails.
        }
        throw error;
      }
    },
    finish: (outcome) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      input.request.signal.removeEventListener("abort", abortFromRequest);
      scoutReportAiActiveRuns.dec();
      const metricStatus =
        outcome.status === "completed"
          ? "success"
          : outcome.status === "cancelled"
            ? "cancelled"
            : "error";
      scoutReportAiRunsTotal.inc({ status: metricStatus });
      scoutReportAiRunDurationSeconds
        .labels(metricStatus)
        .observe((Date.now() - startedAt) / 1000);
      if (sse.writer.isClosed() || outcome.status === "completed") {
        close();
      } else {
        void (async () => {
          try {
            const { quota } = await durableReportAiQuotaStatus(input.identity, {
              exempt: input.exempt,
            });
            emit({
              type: "error",
              message:
                outcome.status === "cancelled"
                  ? "Report AI generation was cancelled."
                  : outcome.status === "interrupted"
                    ? "Report AI generation was interrupted; Scout did not risk a duplicate provider request."
                    : "Report AI generation failed.",
              retryAfterSeconds: null,
              quota,
            });
            await progress.flush();
          } finally {
            close();
          }
        })();
      }
      activeRuns.delete(input.runId);
    },
  };
  activeRuns.set(input.runId, runtime);

  void (async () => {
    try {
      emit({ type: "started", runId: input.runId });
      const supervisor = currentScoutTemporalSupervisor();
      if (supervisor === undefined) throw new Error("Temporal is unavailable");
      await startScoutInteractiveRun(supervisor.client(), {
        stage: configuration.environment,
        kind: "report-ai",
        databaseRunId: input.runId,
      });
    } catch (error) {
      const terminalized = await prisma.scoutInteractiveRun.updateMany({
        where: { id: input.runId, state: "PENDING" },
        data: {
          state: "FAILED",
          outcome: "failed",
          lastError: error instanceof Error ? error.message : String(error),
          completedAt: new Date(),
        },
      });
      // Temporal may have accepted the workflow even when this HTTP request
      // lost its response. If the activity already claimed the row, leave the
      // live runtime and SSE stream alone; the workflow owns finalization.
      if (terminalized.count === 1) {
        runtime.finish({ status: "failed", partialOutputAvailable: false });
      }
    }
  })();

  return sse.response();
}

async function requestTemporalReportAiStop(runId: string): Promise<void> {
  await prisma.scoutInteractiveRun.updateMany({
    where: {
      id: runId,
      state: { in: ["PENDING", "RUNNING"] },
      stopRequestedAt: null,
    },
    data: { stopRequestedAt: new Date() },
  });
  const supervisor = currentScoutTemporalSupervisor();
  if (supervisor === undefined) return;
  try {
    await supervisor
      .client()
      .workflow.getHandle(
        scoutInteractiveWorkflowId(
          configuration.environment,
          "report-ai",
          runId,
        ),
      )
      .signal(requestStopSignal);
  } catch (error) {
    logger.warn(
      `Persisted stop for report-AI run ${runId} before its Workflow could be signalled`,
      error instanceof Error ? error.message : String(error),
    );
  }
}
