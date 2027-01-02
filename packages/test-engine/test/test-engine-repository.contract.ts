/**
 * The `TestEngineRepository` contract, run on the in-memory twin in the `ci`
 * tier (`test-engine-repository.memory.contract.test.ts`) and on PostgreSQL in
 * the `extended` tier
 * (`test-engine-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`, `[txn]`,
 * `[case]`, `[page]`, `[time]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { TestEngineRepository } from "@shepherdjerred/test-engine/store/repository.ts";
import {
  DAY_MS,
  makeCase,
  makeCov,
  makeEval,
  makeRun,
} from "./test-engine-repository.fixtures.ts";
import { testEngineQueryContractCases } from "./test-engine-repository.query-contract.ts";

type TestEngineHarness = StoreHarness<TestEngineRepository>;

const contractCases: readonly StoreContractCase<TestEngineRepository>[] = [
  {
    title:
      "[unique] ingestRun is idempotent by (pipelineNumber, workflow) and deduplicates TestCase across runs",
    async run(h) {
      const startedAt = new Date(h.clock.nowMs() - DAY_MS).toISOString();
      const first = await h.store.ingestRun(
        makeRun({
          pipelineNumber: 101,
          startedAt,
          durationMs: 90_000,
          testCases: [
            makeCase({
              caseName: "persists slug",
              filePath: "packages/golink/src/db.test.ts",
              status: "flaky",
              durationMs: 400,
              retries: 1,
              failureKind: "TimeoutError",
              failureMessage: "timed out",
            }),
          ],
          coverage: [
            makeCov("@shepherdjerred/golink", 160, 200, "runs/101/lcov.info"),
          ],
        }),
      );
      expect(first.created).toBe(true);
      expect(first.testCasesIngested).toBe(1);
      expect(first.coverageWorkspacesIngested).toBe(1);

      const second = await h.store.ingestRun(
        makeRun({
          pipelineNumber: 101,
          startedAt,
          status: "flaky",
          durationMs: 110_000,
          testCases: [
            makeCase({
              caseName: "persists slug",
              filePath: "packages/golink/src/db.test.ts",
              status: "flaky",
              durationMs: 500,
              retries: 1,
              failureKind: "TimeoutError",
              failureMessage: "timed out again",
            }),
          ],
        }),
      );
      expect(second.created).toBe(false);
      expect(second.runId).toBe(first.runId);

      await h.store.ingestRun(
        makeRun({
          pipelineNumber: 102,
          startedAt: new Date(h.clock.nowMs() - 3_600_000).toISOString(),
          testCases: [
            makeCase({
              caseName: "persists slug",
              filePath: "packages/golink/src/db.test.ts",
              durationMs: 300,
            }),
          ],
        }),
      );

      const runs = await h.store.listRuns({});
      expect(runs).toHaveLength(2);
      expect(runs.find((r) => r.pipelineNumber === 101)?.status).toBe("flaky");

      const flaky = await h.store.listFlakyTests({ windowDays: 7 });
      expect(flaky).toHaveLength(1);
      expect(flaky[0]).toMatchObject({
        workspace: "@shepherdjerred/golink",
        caseName: "persists slug",
        totalExecutions: 2,
        flakyExecutions: 1,
        flakeRate: 50,
      });
    },
  },
  {
    title:
      "[order] listRuns and listEvalRuns order newest startedAt first; listFlakyTests and listSlowestTests rank by rate and p95",
    async run(h) {
      const t1 = new Date(h.clock.nowMs() - 3 * DAY_MS).toISOString();
      const t2 = new Date(h.clock.nowMs() - 2 * DAY_MS).toISOString();
      const t3 = new Date(h.clock.nowMs() - 1 * DAY_MS).toISOString();

      await h.store.ingestRun(
        makeRun({
          pipelineNumber: 201,
          startedAt: t1,
          testCases: [
            makeCase({
              workspace: "@shepherdjerred/alpha",
              caseName: "fast-flaky",
              status: "flaky",
              durationMs: 100,
              retries: 1,
            }),
            makeCase({
              workspace: "@shepherdjerred/beta",
              caseName: "slow-steady",
              durationMs: 4000,
            }),
          ],
        }),
      );
      await h.store.ingestRun(
        makeRun({
          pipelineNumber: 203,
          startedAt: t3,
          testCases: [
            makeCase({
              workspace: "@shepherdjerred/alpha",
              caseName: "fast-flaky",
              status: "flaky",
              durationMs: 200,
              retries: 1,
            }),
            makeCase({
              workspace: "@shepherdjerred/beta",
              caseName: "slow-steady",
              status: "flaky",
              durationMs: 8000,
              retries: 1,
            }),
          ],
        }),
      );
      await h.store.ingestRun(makeRun({ pipelineNumber: 202, startedAt: t2 }));

      const runs = await h.store.listRuns({});
      expect(runs.map((r) => r.pipelineNumber)).toEqual([203, 202, 201]);
      const flaky = await h.store.listFlakyTests({ windowDays: 7 });
      expect(flaky.map((row) => row.caseName)).toEqual([
        "fast-flaky",
        "slow-steady",
      ]);
      expect(flaky[0]?.flakeRate).toBe(100);
      expect(flaky[1]?.flakeRate).toBe(50);
      const slowest = await h.store.listSlowestTests({ windowDays: 7 });
      expect(slowest.map((row) => row.caseName)).toEqual([
        "slow-steady",
        "fast-flaky",
      ]);
      expect(slowest[0]?.p95DurationMs).toBe(8000);
      await h.store.ingestEval(makeEval({ suite: "eval-a", startedAt: t1 }));
      await h.store.ingestEval(makeEval({ suite: "eval-b", startedAt: t3 }));
      await h.store.ingestEval(makeEval({ suite: "eval-c", startedAt: t2 }));
      const evalRuns = await h.store.listEvalRuns({});
      expect(evalRuns.map((e) => e.suite)).toEqual([
        "eval-b",
        "eval-c",
        "eval-a",
      ]);
    },
  },
  {
    title:
      "[txn] ingestRun and ingestEval persist complete child rows readable via getRunDetail and getEvalRunDetail",
    async run(h) {
      expect(await h.store.getRunDetail(crypto.randomUUID())).toBeNull();
      expect(await h.store.getEvalRunDetail(crypto.randomUUID())).toBeNull();

      const startedAt = new Date(h.clock.nowMs() - 3_600_000).toISOString();
      const ingested = await h.store.ingestRun(
        makeRun({
          pipelineNumber: 301,
          startedAt,
          testCases: [
            makeCase({
              workspace: "@shepherdjerred/tracker",
              caseName: "case-1",
              durationMs: 120,
            }),
            makeCase({
              workspace: "@shepherdjerred/tracker",
              caseName: "case-2",
              status: "failed",
              failureKind: "AssertionError",
              failureMessage: "expected 1 to be 2",
            }),
          ],
          coverage: [
            makeCov("@shepherdjerred/tracker", 400, 500, "runs/301/lcov.info"),
          ],
        }),
      );

      const detail = await h.store.getRunDetail(ingested.runId);
      expect(detail?.run.pipelineNumber).toBe(301);
      expect(detail?.executions).toHaveLength(2);
      expect(detail?.coverage?.workspaces).toHaveLength(1);
      expect(detail?.coverage?.linePct).toBe(80);

      const evalIngested = await h.store.ingestEval(
        makeEval({
          suite: "txn-eval",
          startedAt,
          cases: [
            { caseName: "c1", status: "passed", score: 0.9, durationMs: 100 },
            { caseName: "c2", status: "failed", score: 0.4, durationMs: 200 },
          ],
        }),
      );
      expect(evalIngested.casesIngested).toBe(2);

      const evalDetail = await h.store.getEvalRunDetail(evalIngested.evalRunId);
      expect(evalDetail?.run.suite).toBe("txn-eval");
      expect(evalDetail?.cases).toHaveLength(2);
    },
  },
  {
    title:
      "[case] listRuns and listEvalRuns filter accurately by workflow, branch, status, trigger, suite, cadence, and workspace",
    async run(h) {
      const t1 = new Date(h.clock.nowMs() - 2 * DAY_MS).toISOString();
      const t2 = new Date(h.clock.nowMs() - 1 * DAY_MS).toISOString();

      await h.store.ingestRun(
        makeRun({
          pipelineNumber: 401,
          workflow: "verify",
          branch: "main",
          event: "push",
          status: "passed",
          startedAt: t1,
        }),
      );
      await h.store.ingestRun(
        makeRun({
          pipelineNumber: 402,
          workflow: "verify",
          branch: "feat/Contract",
          event: "pull_request",
          prNumber: 42,
          status: "failed",
          startedAt: t2,
        }),
      );

      const byBranch = await h.store.listRuns({ branch: "feat/Contract" });
      expect(byBranch.map((r) => r.pipelineNumber)).toEqual([402]);
      expect(await h.store.listRuns({ branch: "feat/contract" })).toHaveLength(
        0,
      );
      const passedVerify = await h.store.listRuns({
        workflow: "verify",
        status: "passed",
      });
      expect(passedVerify.map((r) => r.pipelineNumber)).toEqual([401]);
      const prRuns = await h.store.listRuns({ trigger: "pr" });
      expect(prRuns.map((r) => r.pipelineNumber)).toEqual([402]);

      await h.store.ingestEval(
        makeEval({
          suite: "AlphaSuite",
          workspace: "@shepherdjerred/golink",
          cadence: "scheduled",
          status: "passed",
          startedAt: t1,
        }),
      );
      await h.store.ingestEval(
        makeEval({
          suite: "BetaSuite",
          workspace: "@shepherdjerred/tracker",
          cadence: "manual",
          status: "failed",
          startedAt: t2,
        }),
      );

      const alphaEvals = await h.store.listEvalRuns({ suite: "AlphaSuite" });
      expect(alphaEvals.map((e) => e.suite)).toEqual(["AlphaSuite"]);
      expect(await h.store.listEvalRuns({ suite: "alphasuite" })).toHaveLength(
        0,
      );
      const betaEvals = await h.store.listEvalRuns({
        workspace: "@shepherdjerred/tracker",
        cadence: "manual",
        status: "failed",
      });
      expect(betaEvals.map((e) => e.suite)).toEqual(["BetaSuite"]);
    },
  },
  ...testEngineQueryContractCases,
];

export function describeTestEngineRepositoryContract(
  label: string,
  make: () => Promise<TestEngineHarness>,
): void {
  describe(`TestEngineRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
