import { expect, test, vi } from "vitest";
import { LIVE_HEADERS } from "@shepherdjerred/mc-harness/protocol/live.ts";
import { mcSnapshotRestoreCommand } from "#commands/mc/world.ts";
import { daemonSend } from "#lib/mc/client.ts";

vi.mock("#lib/mc/client.ts", () => ({
  daemonRequest: vi.fn(),
  daemonSend: vi.fn(() => Promise.resolve({ changed: 3 })),
}));

test("a live snapshot restore sends the reason and confirmations", async () => {
  vi.spyOn(console, "log").mockReturnValue();

  await mcSnapshotRestoreCommand(
    {
      target: "live",
      json: false,
      write: { reason: "put the gate back", allowPlayers: true },
    },
    "snap-1",
  );

  expect(vi.mocked(daemonSend).mock.calls[0]?.slice(1)).toEqual([
    "POST",
    "/targets/live/snapshot-restore",
    {
      body: { id: "snap-1" },
      headers: {
        [LIVE_HEADERS.reason]: encodeURIComponent("put the gate back"),
        [LIVE_HEADERS.allowPlayers]: "1",
      },
    },
  ]);
});
