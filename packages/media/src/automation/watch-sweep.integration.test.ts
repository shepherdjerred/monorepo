import { expect, test } from "vitest";
import { watchHarness, watchedTransport } from "./plex-events/test-support.ts";
import { createSweepActivities } from "./sweeps.ts";

const h = watchHarness();

test.each([
  { quarantine: false, checks: 0 },
  { quarantine: true, checks: 1 },
])(
  "the watch sweep queues $checks removal checks when removal is $quarantine",
  async ({ quarantine, checks }) => {
    const f = await h.fixture();
    const retained = {
      where: { targetId: f.media.id, kind: "retain_media" },
    };
    const before = await h.database().operation.count(retained);
    const context = h.context(watchedTransport(true));
    context.gates.quarantine = () => Promise.resolve(quarantine);

    await createSweepActivities(context).sweepMediaWork({
      kind: "watch",
      cursor: null,
      sweepId: crypto.randomUUID(),
    });

    expect((await h.database().operation.count(retained)) - before).toBe(
      checks,
    );
    expect(
      await h
        .database()
        .watchState.findUnique({ where: { userId_mediaId_edition: f.key } }),
    ).toMatchObject({ watched: true });
  },
);
