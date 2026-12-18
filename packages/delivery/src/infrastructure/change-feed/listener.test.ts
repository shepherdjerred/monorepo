import { afterEach, describe, expect, it } from "vitest";
import { eventually, silentPostgres } from "#testing/silent-postgres.ts";
import { createChangeListener } from "./listener.ts";

const FAST = { connectTimeoutMs: 100, queryTimeoutMs: 100, heartbeatMs: 100 };
const listenOnly = (sql: string) =>
  sql.startsWith("LISTEN")
    ? { tag: "LISTEN", status: "I" as const }
    : undefined;

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

describe("change listener on a silent peer", () => {
  it("abandons a connection whose startup is never answered", async () => {
    const peer = await silentPostgres({ greet: false });
    cleanup.push(peer.close);
    const feed = createChangeListener(peer.url, FAST);
    cleanup.push(() => feed.stop());
    const started = feed.start();
    await eventually(() => peer.connections() >= 2);
    await feed.stop();
    await expect(started).resolves.toBeUndefined();
  });

  it("replaces a listening connection that stops answering", async () => {
    const peer = await silentPostgres({ greet: true, answer: listenOnly });
    cleanup.push(peer.close);
    const feed = createChangeListener(peer.url, FAST);
    cleanup.push(() => feed.stop());
    const received: string[] = [];
    feed.subscribe((change) => received.push(change.type));
    await feed.start();
    expect(peer.connections()).toBe(1);
    // The heartbeat times out, the client is closed, and a fresh LISTEN
    // tells browsers to resync what they missed.
    await eventually(() => received.includes("resync"));
    expect(peer.connections()).toBeGreaterThanOrEqual(2);
  });
});
