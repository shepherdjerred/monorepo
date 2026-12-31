import { expect, test } from "vitest";
import { scoutExploreHistoryWorkflowId } from "./explore-history.ts";

test("each kind of history import has its own stable Workflow ID", () => {
  expect(scoutExploreHistoryWorkflowId("beta", "puuid_123", 456)).toBe(
    "scout-beta-explore-history-puuid_123-456",
  );
  expect(
    scoutExploreHistoryWorkflowId("beta", "puuid_123", 456, {
      matchType: "ranked",
    }),
  ).toBe(scoutExploreHistoryWorkflowId("beta", "puuid_123", 456));
  expect(
    scoutExploreHistoryWorkflowId("beta", "puuid_123", 456, {
      matchType: "normal",
    }),
  ).toBe("scout-beta-explore-history-puuid_123-456-normal");
  expect(
    scoutExploreHistoryWorkflowId("beta", "puuid_123", 456, {
      matchType: "ranked",
      purpose: "own_games",
    }),
  ).toBe("scout-beta-explore-history-puuid_123-456-own");
});
