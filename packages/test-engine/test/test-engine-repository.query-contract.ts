import type { StoreContractCase } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import type { TestEngineRepository } from "@shepherdjerred/test-engine/store/repository.ts";
import {
  DAY_MS,
  makeCase,
  makeCov,
  makeEval,
  makeRun,
} from "./test-engine-repository.fixtures.ts";

export const testEngineQueryContractCases: readonly StoreContractCase<TestEngineRepository>[] =
  [
    {
      title:
        "[page] listRuns, listEvalRuns, listFlakyTests, and listSlowestTests honor bounded limit",
      async run(h) {
        for (let i = 1; i <= 4; i += 1) {
          const startedAt = new Date(
            h.clock.nowMs() - (5 - i) * 3_600_000,
          ).toISOString();
          await h.store.ingestRun(
            makeRun({
              pipelineNumber: 500 + i,
              startedAt,
              testCases: [
                makeCase({
                  caseName: `case-${String(i)}`,
                  status: "flaky",
                  durationMs: i * 1000,
                  retries: 1,
                }),
              ],
            }),
          );
          await h.store.ingestEval(
            makeEval({ suite: `suite-${String(i)}`, startedAt }),
          );
        }

        expect(await h.store.listRuns({ limit: 2 })).toHaveLength(2);
        expect(await h.store.listEvalRuns({ limit: 2 })).toHaveLength(2);
        expect(
          await h.store.listFlakyTests({ windowDays: 7, limit: 2 }),
        ).toHaveLength(2);
        expect(
          await h.store.listSlowestTests({ windowDays: 7, limit: 2 }),
        ).toHaveLength(2);
      },
    },
    {
      title:
        "[time] windowDays cutoffs respect the injected clock across overview, coverage trends, and eval suites",
      async run(h) {
        const oldAt = new Date(h.clock.nowMs() - 20 * DAY_MS).toISOString();
        const recentAt = new Date(h.clock.nowMs() - 2 * DAY_MS).toISOString();

        await h.store.ingestRun(
          makeRun({
            pipelineNumber: 601,
            startedAt: oldAt,
            coverage: [
              makeCov("@shepherdjerred/golink", 50, 100, "runs/601/lcov.info"),
            ],
          }),
        );
        await h.store.ingestRun(
          makeRun({
            pipelineNumber: 602,
            startedAt: recentAt,
            coverage: [
              makeCov("@shepherdjerred/golink", 90, 100, "runs/602/lcov.info"),
            ],
          }),
        );

        const overview7 = await h.store.getOverviewSummary(7);
        const overview30 = await h.store.getOverviewSummary(30);
        expect(overview7.totalRuns).toBe(1);
        expect(overview30.totalRuns).toBe(2);

        const trends7 = await h.store.getCoverageTrends(7);
        const trends30 = await h.store.getCoverageTrends(30);
        expect(trends7.map((t) => t.pipelineNumber)).toEqual([602]);
        expect(trends30.map((t) => t.pipelineNumber)).toEqual([601, 602]);

        await h.store.ingestEval(
          makeEval({ suite: "stale-eval", startedAt: oldAt }),
        );
        await h.store.ingestEval(
          makeEval({ suite: "fresh-eval", startedAt: recentAt }),
        );
        const suites7 = await h.store.listEvalSuites(7);
        expect(suites7.find((s) => s.suite === "stale-eval")).toMatchObject({
          runCount: 0,
          stale: true,
        });
        expect(suites7.find((s) => s.suite === "fresh-eval")).toMatchObject({
          runCount: 1,
          stale: false,
        });
      },
    },
  ];
