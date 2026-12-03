import { describe, expect, it } from "vitest";
import type { StormNewsAssignment } from "#shared/promotion/news.ts";
import { stormNewsOccurrenceId } from "#shared/promotion/news.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import { parseStormCommitLog } from "./history.ts";
import {
  readApprovedStormNews,
  readStormNewsLedger,
  reviewStormNews,
  storeStormNewsScan,
  updateStormNewsLedger,
} from "./store.ts";

const head = "a".repeat(40);
const cycle = {
  id: "2026-11-24",
  head,
  through: "2026-11-24T17:00:00.000Z",
  completed: false,
};
const reason = "An update to player history includes match results.";
const update = {
  targetId: "pmc-forum",
  title: null,
  body: "We have been working on match history.",
  commits: [head],
};

async function draftStore() {
  const store = memoryPromotionStore();
  await updateStormNewsLedger(
    (ledger) => ledger.cycles.push({ ...cycle }),
    store,
  );
  await storeStormNewsScan(
    {
      cycle,
      at: cycle.through,
      occurrenceId: "scan",
      updates: [update],
      reason,
    },
    store,
  );
  const { drafts } = await readStormNewsLedger(store);
  const draft = drafts[0];
  if (draft === undefined) throw new Error("Missing test draft");
  const assignment: StormNewsAssignment = {
    draftId: draft.id,
    revision: draft.revision,
    occurrenceId: stormNewsOccurrenceId(
      draft.id,
      draft.revision,
      update.targetId,
    ),
  };
  return { store, assignment };
}

describe("Storm news", () => {
  it("reads commit records across package boundaries including non-gameplay commits", () => {
    const other = "b".repeat(40);
    expect(
      parseStormCommitLog(
        [
          "",
          head,
          "1795539600",
          "Player history reveals match outcomes",
          "\npackages/storm-stats/README.md",
          "",
          other,
          "1795539500",
          "Update another project",
          "\npackages/toolkit/README.md",
          "",
        ].join("\0"),
      ),
    ).toMatchObject([
      { sha: head, files: ["packages/storm-stats/README.md"] },
      { sha: other, files: ["packages/toolkit/README.md"] },
    ]);
  });

  it("gates exact copies by reviewed revision and selected destination", async () => {
    const { store, assignment } = await draftStore();
    await expect(
      readApprovedStormNews(assignment, update.targetId, store),
    ).rejects.toThrow("approved draft");
    await reviewStormNews(
      {
        action: "revise",
        id: cycle.id,
        revision: assignment.revision,
        targetId: update.targetId,
        body: "New reviewed wording.",
      },
      store,
    );
    const { drafts } = await readStormNewsLedger(store);
    const revision = drafts[0]?.revision;
    if (revision === undefined) throw new Error("Missing revised draft");
    expect(revision).not.toBe(assignment.revision);
    const approval = {
      action: "approve" as const,
      id: cycle.id,
      targetIds: [update.targetId],
    };
    await expect(
      reviewStormNews({ ...approval, revision: assignment.revision }, store),
    ).rejects.toThrow("revision changed");
    await reviewStormNews({ ...approval, revision }, store);
    const approved = {
      ...assignment,
      revision,
      occurrenceId: stormNewsOccurrenceId(cycle.id, revision, update.targetId),
    };
    await expect(
      readApprovedStormNews(approved, update.targetId, store),
    ).resolves.toEqual({ body: "New reviewed wording." });
    await expect(
      readApprovedStormNews(approved, "topg", store),
    ).rejects.toThrow("approved draft");
  });

  it("makes a no-news scan healthy and stops duplicate commit evidence crossing weeks", async () => {
    const { store } = await draftStore();
    const next = {
      ...cycle,
      id: "2026-12-01",
      through: "2026-12-01T17:00:00.000Z",
    };
    await updateStormNewsLedger(
      (ledger) => ledger.cycles.push({ ...next }),
      store,
    );
    const scan = {
      cycle: next,
      at: next.through,
      occurrenceId: "scan-next",
      reason: "No additional evidence",
    };
    await expect(
      storeStormNewsScan({ ...scan, updates: [update] }, store),
    ).rejects.toThrow("overlaps");
    await storeStormNewsScan({ ...scan, updates: [] }, store);
    const { drafts, health } = await readStormNewsLedger(store);
    expect(drafts).toHaveLength(1);
    expect(health).toMatchObject({
      consecutiveFailures: 0,
      lastOccurrenceId: "scan-next",
    });
  });
});
