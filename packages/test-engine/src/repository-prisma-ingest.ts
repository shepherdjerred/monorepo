import type { PrismaClient } from "#generated/prisma/client.ts";
import { sumCoverageTotals } from "./repository-coverage.ts";
import {
  normalizeEvalCaseFields,
  normalizeEvalMetricFields,
  normalizeEvalRunFields,
} from "./repository-evals.ts";
import {
  deriveCoverageScope,
  deriveTestClass,
  deriveTrigger,
} from "./shared/classification.ts";
import type {
  IngestEvalPayload,
  IngestEvalResult,
  IngestRunPayload,
  IngestRunResult,
} from "./shared/ingest-schema.ts";

export async function ingestRunInPrisma(
  prisma: PrismaClient,
  payload: IngestRunPayload,
  now: Date,
): Promise<IngestRunResult> {
  const startedAt = new Date(payload.startedAt);
  const testClass = payload.testClass ?? deriveTestClass(payload.workflow);
  const trigger =
    payload.trigger ??
    deriveTrigger(payload.workflow, payload.event, payload.branch);
  const coverageScope =
    payload.coverageScope ?? deriveCoverageScope(payload.workflow);

  return prisma.$transaction(
    async (tx) => {
      const existing = await tx.testRun.findUnique({
        where: {
          pipelineNumber_workflow: {
            pipelineNumber: payload.pipelineNumber,
            workflow: payload.workflow,
          },
        },
        select: { id: true },
      });

      const run = await tx.testRun.upsert({
        where: {
          pipelineNumber_workflow: {
            pipelineNumber: payload.pipelineNumber,
            workflow: payload.workflow,
          },
        },
        create: {
          pipelineNumber: payload.pipelineNumber,
          workflow: payload.workflow,
          testClass,
          trigger,
          commitSha: payload.commitSha,
          branch: payload.branch,
          event: payload.event,
          prNumber: payload.prNumber ?? null,
          status: payload.status,
          durationMs: payload.durationMs,
          startedAt,
          s3Prefix: payload.s3Prefix ?? null,
          ingestedAt: now,
        },
        update: {
          testClass,
          trigger,
          commitSha: payload.commitSha,
          branch: payload.branch,
          event: payload.event,
          prNumber: payload.prNumber ?? null,
          status: payload.status,
          durationMs: payload.durationMs,
          startedAt,
          s3Prefix: payload.s3Prefix ?? null,
          ingestedAt: now,
        },
      });

      await tx.testExecution.deleteMany({ where: { runId: run.id } });

      const uniqueCases = new Map<string, (typeof payload.testCases)[number]>();
      for (const tc of payload.testCases) {
        const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
        if (!uniqueCases.has(key)) {
          uniqueCases.set(key, tc);
        }
      }

      const caseIdByKey = new Map<string, string>();
      if (uniqueCases.size > 0) {
        await tx.testCase.createMany({
          data: [...uniqueCases.values()].map((tc) => ({
            workspace: tc.workspace,
            suiteName: tc.suiteName,
            caseName: tc.caseName,
            filePath: tc.filePath ?? null,
            runner: tc.runner,
            firstSeenAt: startedAt,
            lastSeenAt: startedAt,
          })),
          skipDuplicates: true,
        });

        const workspaces = [
          ...new Set([...uniqueCases.values()].map((tc) => tc.workspace)),
        ];
        const existingCases = await tx.testCase.findMany({
          where: { workspace: { in: workspaces } },
          select: {
            id: true,
            workspace: true,
            suiteName: true,
            caseName: true,
          },
        });
        for (const row of existingCases) {
          const key = `${row.workspace}\0${row.suiteName}\0${row.caseName}`;
          if (uniqueCases.has(key)) {
            caseIdByKey.set(key, row.id);
          }
        }

        const matchedIds = [...caseIdByKey.values()];
        if (matchedIds.length > 0) {
          await tx.testCase.updateMany({
            where: { id: { in: matchedIds } },
            data: { lastSeenAt: startedAt },
          });
        }
      }

      if (payload.testCases.length > 0) {
        await tx.testExecution.createMany({
          data: payload.testCases.map((tc) => {
            const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
            const testCaseId = caseIdByKey.get(key);
            if (testCaseId === undefined) {
              throw new Error(`Missing testCaseId for ${key}`);
            }
            return {
              runId: run.id,
              testCaseId,
              status: tc.status,
              durationMs: tc.durationMs,
              retries: tc.retries,
              failureKind: tc.failureKind ?? null,
              failureMessage: tc.failureMessage ?? null,
              createdAt: startedAt,
            };
          }),
        });
      }

      let coverageWorkspacesIngested = 0;
      if (payload.coverage !== undefined) {
        await tx.coverageRun.deleteMany({ where: { runId: run.id } });
        if (payload.coverage.length > 0) {
          const totals = sumCoverageTotals(payload.coverage);
          await tx.coverageRun.create({
            data: {
              runId: run.id,
              scope: coverageScope,
              ...totals,
              createdAt: startedAt,
              workspaces: {
                create: payload.coverage.map((item) => ({
                  workspace: item.workspace,
                  format: item.format,
                  linesTotal: item.linesTotal,
                  linesCovered: item.linesCovered,
                  functionsTotal: item.functionsTotal,
                  functionsCovered: item.functionsCovered,
                  branchesTotal: item.branchesTotal,
                  branchesCovered: item.branchesCovered,
                  s3Key: item.s3Key ?? null,
                })),
              },
            },
          });
          coverageWorkspacesIngested = payload.coverage.length;
        }
      }

      return {
        runId: run.id,
        created: existing === null,
        testCasesIngested: payload.testCases.length,
        coverageWorkspacesIngested,
      };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}

export async function ingestEvalInPrisma(
  prisma: PrismaClient,
  payload: IngestEvalPayload,
  now: Date,
): Promise<IngestEvalResult> {
  const created = await prisma.evalRun.create({
    data: {
      ...normalizeEvalRunFields(payload, now),
      metrics: {
        create: payload.metrics.map((metric) =>
          normalizeEvalMetricFields(metric),
        ),
      },
      cases: {
        create: payload.cases.map((item) => normalizeEvalCaseFields(item)),
      },
    },
    select: { id: true },
  });

  return {
    evalRunId: created.id,
    metricsIngested: payload.metrics.length,
    casesIngested: payload.cases.length,
  };
}
