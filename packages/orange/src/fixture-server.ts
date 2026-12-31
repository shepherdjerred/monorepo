import path from "node:path";
import { renderOrangeRoute } from "./client/entry-server.tsx";
import {
  createBehaviorConfig,
  loadBootstrap,
  resolveRuntimeSecrets,
} from "./config.ts";
import { createFixtureCategorizer } from "./server/categorizer/fixture.ts";
import { createHnApps } from "./server/app.ts";
import { FRONT_PAGE_SIZE } from "./server/chrono/selection.ts";
import { createFixtureHnProxy } from "./server/hn-proxy/fixture.ts";
import {
  createFixtureHnUpstream,
  type FixtureHnUpstream,
} from "./server/hn-upstream/fixture.ts";
import { createHnMetrics } from "./server/metrics.ts";
import { MemoryHnStore } from "./server/store-memory.ts";
import type { HnStore, UpsertStoryRankInput } from "./server/store-types.ts";

// Realistic peak ranks spanning top10, top50pct, top20, homepage, and all
// distributed across today, yesterday, and 2 days ago.
const FIXTURE_PEAK_RANKS = [
  1, 4, 12, 18, 24, 33, 2, 7, 14, 19, 27, 5, 29, 9, 35,
] as const;

export async function seedFixtureRankSnapshots(
  store: HnStore,
  upstream: FixtureHnUpstream,
): Promise<number> {
  const ids = await upstream.getTopStoryIds(100);
  const stories = await upstream.getStoriesByIds(ids);
  const todayStartMs = Math.floor(Date.now() / 86_400_000) * 86_400_000;

  const inputs: UpsertStoryRankInput[] = stories.map((story, index) => {
    const rank = FIXTURE_PEAK_RANKS[index] ?? Math.min(35, 10 + index * 2);
    const storyTimeMs = story.time * 1000;
    const isToday = storyTimeMs >= todayStartMs;
    return {
      itemId: story.id,
      title: story.title,
      url: story.url,
      domain: story.domain,
      by: story.by,
      storyTime: new Date(storyTimeMs),
      rank,
      currentRank: isToday ? rank : null,
      score: story.score,
      descendants: story.descendants,
      frontPageAt: rank <= FRONT_PAGE_SIZE ? new Date(storyTimeMs) : null,
    };
  });

  return store.upsertStoryRankSnapshots(inputs, true);
}

if (import.meta.main) {
  const rawPort = process.argv[2] ?? Bun.env["PORT"] ?? "7450";
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid port argument: ${rawPort}`);
  }

  const bootstrap = loadBootstrap({
    ...Bun.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    ORANGE_INTERNAL_PORT: "0",
    ORANGE_METRICS_PORT: "0",
    ORANGE_PUBLIC_ORIGIN: `http://127.0.0.1:${String(port)}`,
    ENVIRONMENT: "test",
    ORANGE_FIXTURE_MODE: "1",
    FEATURE_FLAGS_MODE: "disabled",
  });

  const store = new MemoryHnStore();
  const upstream = createFixtureHnUpstream();
  const proxy = createFixtureHnProxy(upstream);
  const seededCount = await seedFixtureRankSnapshots(store, upstream);

  const behavior = createBehaviorConfig(false);
  const metrics = createHnMetrics();
  const categorizer = createFixtureCategorizer({
    store,
    upstream,
    behavior,
    metrics,
  });
  await categorizer.runCycle();

  const clientDistDir = path.resolve(import.meta.dir, "../dist/client");
  const apps = createHnApps({
    store,
    upstream,
    proxy,
    behavior,
    categorizer,
    secrets: resolveRuntimeSecrets(bootstrap),
    publicOrigin: bootstrap.ORANGE_PUBLIC_ORIGIN,
    environment: bootstrap.ENVIRONMENT,
    clientDistDir,
    metrics,
    renderRoute: renderOrangeRoute,
  });

  const server = Bun.serve({
    hostname: bootstrap.HOST,
    port: bootstrap.PORT,
    fetch: apps.publicApp.fetch,
  });

  console.warn(
    `orange fixture server ready on http://${bootstrap.HOST}:${String(server.port)} (seeded ${String(seededCount)} rank snapshots)`,
  );

  const shutdown = async (): Promise<void> => {
    await server.stop(true);
    await store.close();
  };

  process.once("SIGTERM", () => {
    void shutdown();
  });
  process.once("SIGINT", () => {
    void shutdown();
  });
}
