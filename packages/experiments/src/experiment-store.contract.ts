/**
 * The `ExperimentStore` contract, run on the in-memory twin in the `ci` tier
 * (`experiment-store.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`experiment-store.postgres.contract.integration.test.ts`).
 * When the twin fails a case PostgreSQL passes, fix the twin; when PostgreSQL
 * fails, fix `postgres.ts`.
 *
 * Every case title carries one divergence tag. `[page]` does not apply: `list`
 * has no cursor or limit and returns every match.
 */
import type {
  ManualClock,
  StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Experiment } from "./contract.ts";
import { type ExperimentWriteContext, pacificDate } from "./domain.ts";
import { createLifecycleContractCase } from "./experiment-store.lifecycle-contract.ts";
import type { ExperimentStore, ExperimentWrite } from "./store.ts";

type ExperimentStoreHarness = StoreHarness<ExperimentStore>;

export type ExperimentStoreContractCase = {
  readonly title: string;
  readonly run: (harness: StoreHarness<ExperimentStore>) => Promise<void>;
};

const completePlan = {
  change: "Warm the Turbo remote cache before PR verify",
  hypothesis: "Cold PR pipelines finish sooner",
  scope: "Woodpecker verify on pull requests",
  successCriteria: "p50 verify time drops by 10%",
  measurementMethod: "toolkit ci timings over 50 PR pipelines",
};

type Draft = {
  readonly title: string;
  readonly owner?: string;
  readonly reviewDate?: string | null;
  readonly complete?: boolean;
};

function contextOf(clock: ManualClock): ExperimentWriteContext {
  return { actor: "toolkit", at: clock.iso(), today: pacificDate(clock.now()) };
}

function createWrite(draft: Draft, requestId = crypto.randomUUID()) {
  return {
    kind: "create",
    input: {
      requestId,
      title: draft.title,
      owner: draft.owner ?? "jerred",
      reviewDate: draft.reviewDate ?? "2026-12-04",
      ...(draft.complete === false ? {} : { plan: completePlan }),
    },
  } as const satisfies ExperimentWrite;
}

function startWrite(experiment: Experiment, requestId = crypto.randomUUID()) {
  return {
    id: experiment.id,
    command: {
      kind: "start",
      input: { requestId, expectedRevision: experiment.revision },
    },
  } as const satisfies ExperimentWrite;
}

function write(
  { store, clock }: ExperimentStoreHarness,
  command: ExperimentWrite,
): Promise<Experiment> {
  return store.write(command, contextOf(clock));
}

async function running(
  harness: ExperimentStoreHarness,
  draft: Draft,
): Promise<Experiment> {
  return write(harness, startWrite(await write(harness, createWrite(draft))));
}

async function listedIds(
  { store, clock }: ExperimentStoreHarness,
  query: Parameters<ExperimentStore["list"]>[0],
  today = pacificDate(clock.now()),
): Promise<string[]> {
  const items = await store.list(query, today);
  return items.map(({ id }) => id);
}

/** `find` read through a binding, since `store.find(…)` reads like `Array#find`. */
function findOne(
  { store }: ExperimentStoreHarness,
  id: string,
  today = "2026-11-27",
): Promise<Experiment | null> {
  const { find } = store;
  return find(id, today);
}

function byId(...ids: string[]): string[] {
  return ids.toSorted();
}

export const experimentStoreContractCases: readonly ExperimentStoreContractCase[] =
  [
    {
      title: "[order] list puts the newest update first and breaks ties by id",
      async run(harness) {
        const first = await write(
          harness,
          createWrite({ title: "Cache warmup" }),
        );
        const tied = await write(harness, createWrite({ title: "Agent pool" }));
        harness.clock.advance(1);
        const newest = await write(
          harness,
          createWrite({ title: "Lint shards" }),
        );
        expect(await listedIds(harness, {})).toEqual([
          newest.id,
          ...byId(first.id, tied.id),
        ]);

        harness.clock.advance(1);
        const edited = await write(harness, {
          id: first.id,
          command: {
            kind: "edit",
            input: {
              requestId: crypto.randomUUID(),
              expectedRevision: first.revision,
              title: "Cache warmup for PR verify",
            },
          },
        });
        expect(await listedIds(harness, { view: "drafts" })).toEqual([
          edited.id,
          newest.id,
          tied.id,
        ]);
      },
    },
    {
      title:
        "[order] the due view lists the earliest review date first and breaks ties by id",
      async run(harness) {
        const later = await running(harness, {
          title: "Nightly shard count",
          reviewDate: "2026-11-25",
        });
        const early = await running(harness, {
          title: "Renovate batch size",
          reviewDate: "2026-11-20",
        });
        const tied = await running(harness, {
          title: "Talos image cache",
          reviewDate: "2026-11-20",
        });
        expect(await listedIds(harness, { view: "due" }, "2026-11-27")).toEqual(
          [...byId(early.id, tied.id), later.id],
        );
      },
    },
    {
      title:
        "[unique] replaying a request ID returns the first result and adds no record",
      async run(harness) {
        const create = createWrite({ title: "Cache warmup" });
        const created = await write(harness, create);
        harness.clock.advance(60_000);
        expect(await write(harness, create)).toEqual(created);
        expect(await listedIds(harness, {})).toEqual([created.id]);

        const start = startWrite(created);
        const started = await write(harness, start);
        harness.clock.advance(60_000);
        expect(await write(harness, start)).toEqual(started);
        const replayed = await findOne(harness, created.id);
        expect(replayed?.timeline).toHaveLength(2);
      },
    },
    {
      title:
        "[unique] reusing a request ID for a different write is a request_id_conflict",
      async run(harness) {
        const requestId = crypto.randomUUID();
        const created = await write(
          harness,
          createWrite({ title: "Cache warmup" }, requestId),
        );
        await expect(
          write(harness, createWrite({ title: "Agent pool" }, requestId)),
        ).rejects.toMatchObject({ status: 409, code: "request_id_conflict" });
        const listed = await harness.store.list({}, "2026-11-27");
        expect(listed.map(({ id, title }) => ({ id, title }))).toEqual([
          { id: created.id, title: "Cache warmup" },
        ]);
      },
    },
    {
      title:
        "[txn] a rejected command stores neither its change nor its request ID",
      async run(harness) {
        const draft = await write(
          harness,
          createWrite({ title: "Cache warmup", complete: false }),
        );
        await expect(write(harness, startWrite(draft))).rejects.toMatchObject({
          status: 422,
          code: "incomplete_plan",
        });

        const requestId = crypto.randomUUID();
        const edit = (expectedRevision: number) =>
          ({
            id: draft.id,
            command: {
              kind: "edit",
              input: { requestId, expectedRevision, plan: completePlan },
            },
          }) as const satisfies ExperimentWrite;
        await expect(
          write(harness, edit(draft.revision + 1)),
        ).rejects.toMatchObject({ status: 409, code: "revision_conflict" });
        expect(await findOne(harness, draft.id)).toEqual(draft);

        // Had the failed edit kept its receipt, this would be a request_id_conflict.
        const edited = await write(harness, edit(draft.revision));
        expect(edited.revision).toBe(2);
        expect(edited.timeline.map(({ kind }) => kind)).toEqual([
          "created",
          "edited",
        ]);
      },
    },
    {
      title:
        "[txn] concurrent duplicates of one write settle to a single change",
      async run(harness) {
        const create = createWrite({
          title: "Cache warmup",
          reviewDate: "2026-11-27",
        });
        const [created, duplicate] = await Promise.all([
          write(harness, create),
          write(harness, create),
        ]);
        expect(duplicate).toEqual(created);

        const start = startWrite(created);
        const [started, repeat] = await Promise.all([
          write(harness, start),
          write(harness, start),
        ]);
        expect(repeat).toEqual(started);
        expect(started.timeline).toHaveLength(2);
        expect(await listedIds(harness, {})).toEqual([created.id]);
        expect(await harness.store.countDue("2026-11-27")).toBe(1);
      },
    },
    {
      title:
        "[case] search ignores case in titles and owners and matches an id in any case",
      async run(harness) {
        const cache = await write(
          harness,
          createWrite({ title: "CI cache warmup", owner: "jerred" }),
        );
        const pool = await write(
          harness,
          createWrite({ title: "Woodpecker agent pool", owner: "Platform" }),
        );
        expect(cache.identifier).toBe("EXP-1");
        expect(pool.identifier).toBe("EXP-2");
        expect(await listedIds(harness, { q: "ci CACHE" })).toEqual([cache.id]);
        expect(await listedIds(harness, { q: "platform" })).toEqual([pool.id]);
        expect(await listedIds(harness, { q: "JERRED" })).toEqual([cache.id]);
        expect(await listedIds(harness, { q: cache.id.toUpperCase() })).toEqual(
          [cache.id],
        );
        expect(await listedIds(harness, { q: "exp-1" })).toEqual([cache.id]);
        expect(await listedIds(harness, { q: "EXP-2" })).toEqual([pool.id]);

        // Lookup and mutation work by EXP-N, exp-N, or UUID.
        expect(await findOne(harness, "EXP-1")).toEqual(cache);
        expect(await findOne(harness, "exp-1")).toEqual(cache);
        const edited = await write(harness, {
          id: "exp-1",
          command: {
            kind: "edit",
            input: {
              requestId: crypto.randomUUID(),
              expectedRevision: cache.revision,
              title: "CI cache warmup v2",
            },
          },
        });
        expect(edited.id).toBe(cache.id);
        expect(edited.identifier).toBe("EXP-1");
        expect(edited.revision).toBe(2);
        expect(await findOne(harness, cache.id)).toEqual(edited);
        expect(await findOne(harness, "EXP-1")).toEqual(edited);
      },
    },
    {
      title:
        "[case] search treats LIKE wildcards and backslashes as literal text",
      async run(harness) {
        const underscore = await write(
          harness,
          createWrite({ title: "p95_latency budget" }),
        );
        const backslash = await write(
          harness,
          createWrite({ title: String.raw`C:\runner cache` }),
        );
        await write(harness, createWrite({ title: "p95 latency budget" }));
        expect(await listedIds(harness, { q: "p95_" })).toEqual([
          underscore.id,
        ]);
        expect(await listedIds(harness, { q: "%" })).toEqual([]);
        expect(await listedIds(harness, { q: "\\" })).toEqual([backslash.id]);
      },
    },
    {
      title: "[time] timestamps round-trip at millisecond precision in UTC",
      async run(harness) {
        const createdAt = harness.clock.iso();
        const created = await write(
          harness,
          createWrite({ title: "Cache warmup" }),
        );
        harness.clock.advance(1);
        const startedAt = harness.clock.iso();
        const started = await write(harness, startWrite(created));
        expect([createdAt, startedAt]).toEqual([
          "2026-11-27T08:00:00.123Z",
          "2026-11-27T08:00:00.124Z",
        ]);

        const found = await findOne(harness, created.id);
        expect(found).toEqual(started);
        expect(found).toMatchObject({
          createdAt,
          updatedAt: startedAt,
          startedAt,
        });
        expect(found?.timeline.map(({ at }) => at)).toEqual([
          createdAt,
          startedAt,
        ]);
        const [summary] = await harness.store.list({}, "2026-11-27");
        expect(summary).toMatchObject({ createdAt, updatedAt: startedAt });
      },
    },
    {
      title:
        "[time] a running experiment is due from its review date, not the day before",
      async run(harness) {
        const due = await running(harness, {
          title: "Cache warmup",
          reviewDate: "2026-11-28",
        });
        await write(
          harness,
          createWrite({ title: "Agent pool", reviewDate: "2026-11-01" }),
        );
        const { store } = harness;
        expect(await store.countDue("2026-11-27")).toBe(0);
        expect(await store.countDue("2026-11-28")).toBe(1);
        const before = await findOne(harness, due.id, "2026-11-27");
        const on = await findOne(harness, due.id, "2026-11-28");
        expect([before?.isDue, on?.isDue]).toEqual([false, true]);
        expect(await listedIds(harness, { view: "due" }, "2026-11-27")).toEqual(
          [],
        );
        expect(await listedIds(harness, { view: "due" }, "2026-11-28")).toEqual(
          [due.id],
        );
        const [summary] = await store.list({ view: "running" }, "2026-11-28");
        expect(summary?.isDue).toBe(true);
      },
    },
    createLifecycleContractCase(write),
  ];

export function describeExperimentStoreContract(
  label: string,
  make: () => Promise<StoreHarness<ExperimentStore>>,
): void {
  describe(`ExperimentStore contract (${label})`, () => {
    let harness: ExperimentStoreHarness | undefined;
    beforeEach(async () => {
      harness = await make();
    });
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });
    for (const contractCase of experimentStoreContractCases) {
      it(contractCase.title, async () => {
        if (harness === undefined)
          throw new Error("The store harness is not open");
        await contractCase.run(harness);
      });
    }
  });
}
