import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect, test } from "vitest";
import {
  baseSha,
  commit1,
  queueForTrain,
  setup,
  trainSha,
  tree1,
} from "./merge-train-fixture.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;

async function claim(fx: Fixture, id: string, kind: MergeTrainWork["kind"]) {
  const work = await fx.claimTrain();
  expect(work).toMatchObject({ id, kind });
  if (work === null) throw new Error(`Expected ${kind} for ${id}`);
  return work;
}

async function assembled(fx: Fixture, work: MergeTrainWork) {
  await fx.reportTrain(work, {
    kind: "assembled",
    baseSha,
    branchName: `merge-train/${work.id}-a1`,
    trainSha,
    included: work.members.map(({ batchId }) => ({
      batchId,
      expectedTreeSha: tree1,
    })),
    evicted: [],
  });
}

const verified = {
  kind: "verified" as const,
  pipelineUrl: woodpeckerPipelineLink(91).url,
};

/** MT-1 failed and split into MT-2 and MT-3. */
async function split(fx: Fixture) {
  await queueForTrain(fx, [311, 312]);
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
  await fx.expireLease("MT-1");
  await fx.reportTrain(await claim(fx, "MT-1", "verify"), {
    kind: "ci-failed",
    reason: "verify failed on combined train",
    pipelineUrl: woodpeckerPipelineLink(90).url,
  });
  await fx.sql`UPDATE merge_trains SET branch_cleaned = true WHERE id = 'MT-1'`;
}

test("both halves of a split verify at once when two trains are allowed, and one lands at a time", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await assembled(fx, await claim(fx, "MT-3", "assemble"));

  await fx.expireLease("MT-2");
  await fx.reportTrain(await claim(fx, "MT-2", "verify"), verified);
  const land = await claim(fx, "MT-2", "land");
  // Main is moving, so the other train must not judge its base yet.
  await fx.expireLease("MT-3");
  expect(await fx.claimTrain()).toBeNull();
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed the left half",
    memberResults: land.members.map(({ batchId }) => ({
      batchId,
      status: "landed",
      commits: [commit1],
    })),
  });

  const other = await claim(fx, "MT-3", "verify");
  expect(other.siblingLandedTip).toBe(commit1);
});

test("a third train waits while two verify", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await assembled(fx, await claim(fx, "MT-3", "assemble"));
  await fx.sql`INSERT INTO merge_trains(id, snapshot)
    SELECT 'MT-9', snapshot || '{"id":"MT-9","state":"assembling"}'::jsonb
    FROM merge_trains WHERE id = 'MT-3'`;
  expect(await fx.claimTrain()).toBeNull();
});

test("a verified train that waits to land blocks new branches", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await fx.sql`UPDATE merge_trains
    SET snapshot = snapshot || '{"state":"ready"}'::jsonb,
        available_at = now() + interval '1 hour'
    WHERE id = 'MT-2'`;
  expect(await fx.claimTrain()).toBeNull();
});

test("with one train allowed, the other half waits and gets no sibling tip", async () => {
  await using fx = await setup();
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  expect(await fx.claimTrain()).toBeNull();
  await fx.expireLease("MT-2");
  const verify = await claim(fx, "MT-2", "verify");
  expect(verify).not.toHaveProperty("siblingLandedTip");
});
