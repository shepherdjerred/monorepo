import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";

const h = automationTestHarness();
const HOUR = 3_600_000;

async function metric(name: string): Promise<number> {
  const text = await renderMediaMetrics(h.database());
  const line = text.split("\n").find((row) => row.startsWith(`${name} `));
  return Number(line?.slice(name.length + 1));
}

async function command(written: number, due: number): Promise<void> {
  await h.database().operation.create({
    data: {
      kind: "cleanup_upgrade",
      payload: {},
      outbox: {
        create: {
          kind: "cleanup_upgrade",
          payload: {},
          createdAt: new Date(Date.now() + written),
          availableAt: new Date(Date.now() + due),
        },
      },
    },
  });
}

const count = () => metric("media_operations_reconciling");

test("a command written now for next week is not a stalled command", async () => {
  await command(-24 * HOUR, 24 * HOUR);
  expect(await metric("media_outbox_oldest_age_seconds")).toBe(0);
  expect(await metric("media_outbox_pending")).toBe(1);

  await command(-3 * HOUR, -HOUR);
  const age = await metric("media_outbox_oldest_age_seconds");
  expect(age).toBeGreaterThanOrEqual(3600);
  expect(age).toBeLessThan(3700);
});

test("only the newest job that a person must settle is counted", async () => {
  let written = 0;
  const job = async (
    kind: string,
    targetId: string,
    status: "reconciling" | "completed" | "failed",
    reason: string,
  ) => {
    written += 1000;
    await h.database().operation.create({
      data: {
        kind,
        targetId,
        status,
        payload: {},
        result: { reason },
        createdAt: new Date(Date.now() - HOUR + written),
      },
    });
  };
  await job("reconcile_media", "a", "reconciling", "acquisition_failed");
  await job("reconcile_movie_edition_v4", "b", "failed", "torrent_missing");
  // Waiting on its own, and a retired kind that nothing can run again.
  expect(await count()).toBe(0);

  await job("reconcile_media", "a", "reconciling", "torrent_missing");
  await job("reconcile_media", "a", "reconciling", "torrent_missing");
  await job("acquire_subtitles", "a", "failed", "provider_error");
  // Two attempts at one job are one job; another kind is its own.
  expect(await count()).toBe(2);

  await job("reconcile_media", "a", "completed", "available");
  expect(await count()).toBe(1);
});
