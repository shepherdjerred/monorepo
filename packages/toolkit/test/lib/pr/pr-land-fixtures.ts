import path from "node:path";
import { vi } from "vitest";
import { GitHubClient } from "#lib/ci/github.ts";
import { CiObserver } from "#lib/ci/observer.ts";
import {
  PrLandReceiptSchema,
  type PrLandReceipt,
} from "#lib/ci/stale-base/receipts.ts";
import type { WaitResult } from "#lib/ci/wait/wait.ts";
import { ciFixture, CI_HEAD } from "#test/lib/ci/fixtures.ts";

export const TEST_MERGE_SHA = "c".repeat(40);
const TEST_WOODPECKER = {
  baseUrl: "https://woodpecker.sjer.red",
  token: "test",
  repoId: 1,
};

export const NO_MERGE_QUOTA = (): Promise<null> => Promise.resolve(null);

export function landTestObserver(): CiObserver {
  return new CiObserver(new GitHubClient("test"), TEST_WOODPECKER);
}

export function readyWaitResult(
  mainState: "green" | "red" = "green",
): WaitResult {
  const snapshot = ciFixture();
  return {
    snapshot: {
      ...snapshot,
      main: { ...snapshot.main, state: mainState },
    },
    verdict: { outcome: "ready", reasons: [], commands: [] },
    elapsedMs: 1,
  };
}

export function stubPrForLand(
  merged: { value: boolean },
  headSha = CI_HEAD,
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL) => {
      const url = new URL(input);
      if (url.pathname.includes("/compare/")) {
        return Promise.resolve(
          Response.json({
            status: "identical",
            ahead_by: 0,
            behind_by: 0,
            total_commits: 0,
            base_commit: { sha: headSha },
            merge_base_commit: { sha: headSha },
            commits: [],
            files: [],
          }),
        );
      }
      if (!url.pathname.endsWith("/pulls/99")) {
        return Promise.reject(new Error(`Unexpected request ${url.pathname}`));
      }
      const pr = ciFixture().pr;
      return Promise.resolve(
        Response.json({
          ...pr,
          merged: merged.value,
          state: merged.value ? "closed" : "open",
          merge_commit_sha: merged.value ? TEST_MERGE_SHA : null,
          head: { sha: headSha, ref: "feature" },
        }),
      );
    }),
  );
}

export async function readLandReceipts(
  stateDir: string,
): Promise<PrLandReceipt[]> {
  const raw = await Bun.file(path.join(stateDir, "pr-land.ndjson")).text();
  return raw
    .trim()
    .split("\n")
    .map((line) => PrLandReceiptSchema.parse(JSON.parse(line)));
}
