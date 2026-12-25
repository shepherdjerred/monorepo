import { beforeEach, expect, test } from "vitest";
import type { LegacyTitle } from "#domain/legacy-handover/step.ts";
import { MediaRequestCommands } from "#infrastructure/request-commands.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { queueLifecycleNotifications } from "#automation/notifications/events.ts";
import { automationTestHarness } from "#testing/automation.ts";
import type { LegacyHandoverContext } from "./context.ts";
import { handOverLegacyTitles } from "./run.ts";

const harness = automationTestHarness();
const ALL = { releaseAll: true, chosen: new Set<string>() };
const REPORT = { releaseAll: false, chosen: new Set<string>() };
const DAY = 86_400_000;
let tmdbId = 80_000;
let sonarr: ReturnType<typeof fakeApp>;
let excluded: string[];
let included: string[];
let now: Date;

/** Sonarr with its records in memory; `log` keeps the order of its releases. */
function fakeApp(name: "sonarr" | "radarr") {
  const titles = new Map<string, LegacyTitle>();
  const paths = new Map<number, string[]>();
  const released: string[] = [];
  return {
    name,
    records: titles,
    paths,
    released,
    failRelease: false,
    titles: () => Promise.resolve([...titles.values()]),
    files: (id: number) => Promise.resolve(paths.get(id) ?? []),
  };
}

function context(): LegacyHandoverContext {
  return {
    ...harness.context(),
    now: () => now,
    apps: [
      {
        name: sonarr.name,
        titles: sonarr.titles,
        files: sonarr.files,
        release: (id) => {
          const key = `sonarr:${String(id)}`;
          const record = sonarr.records.get(key);
          if (record === undefined || sonarr.failRelease)
            return Promise.reject(new Error("Sonarr did not answer"));
          // Sonarr lists only what it monitors as missing.
          sonarr.records.set(key, { ...record, monitored: false, missing: [] });
          sonarr.released.push(key);
          return Promise.resolve();
        },
      },
    ],
    // Every episode "123" belongs to the show "9123".
    plex: {
      metadata: (ratingKey) =>
        Promise.resolve({
          ratingKey,
          type: "episode",
          title: "Episode",
          grandparentRatingKey: `9${ratingKey}`,
        }),
    },
    maintainerr: {
      exclude: (key) => {
        excluded.push(key);
        return Promise.resolve();
      },
      include: (key) => {
        included.push(key);
        return Promise.resolve();
      },
    },
  };
}

beforeEach(async () => {
  const db = harness.database();
  await db.legacyTitle.deleteMany();
  await db.legacyExclusion.deleteMany();
  await db.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: { mode: "active", recoveryEpoch: 0 },
  });
  sonarr = fakeApp("sonarr");
  excluded = [];
  included = [];
  now = new Date();
});

/** The owner, a show with two episodes, and Sonarr's record of it. */
async function show(change: Partial<LegacyTitle> = {}) {
  const db = harness.database();
  const owner =
    (await db.mediaUser.findFirst({ where: { role: "owner" } })) ??
    (await db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Owner",
        role: "owner",
      },
    }));
  await db.plexIdentityMapping.upsert({
    where: { userId: owner.id },
    create: {
      userId: owner.id,
      serverMachineId: "fixture-server",
      serverAccountId: owner.plexAccountId,
      kind: "account",
      permittedSectionIds: ["1", "2"],
      permittedMediaKinds: ["movie", "series"],
      verifiedAt: new Date(),
    },
    update: { verifiedAt: new Date() },
  });
  tmdbId++;
  const series = await db.mediaItem.create({
    data: { kind: "series", title: "Harbour", tmdbId },
  });
  const season = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season 1",
      parentId: series.id,
      seasonNumber: 1,
    },
  });
  const episodes = await Promise.all(
    [1, 2].map((episodeNumber) =>
      db.mediaItem.create({
        data: {
          kind: "episode",
          title: `Episode ${String(episodeNumber)}`,
          parentId: season.id,
          seasonNumber: 1,
          episodeNumber,
          airDate: new Date("2020-01-01"),
        },
      }),
    ),
  );
  const id = tmdbId;
  const file = `Harbour ${String(id)}/S01E01.mkv`;
  await db.libraryAsset.create({
    data: {
      path: `/data/tv/${file}`,
      state: "published",
      sizeBytes: 1n,
      properties: {},
    },
  });
  sonarr.paths.set(id, [`/tv/${file}`]);
  const title: LegacyTitle = {
    id: `sonarr:${String(id)}`,
    kind: "series",
    tmdbId,
    title: "Harbour",
    monitored: true,
    continuing: true,
    queued: false,
    fileCount: 1,
    missing: [],
    ...change,
  };
  sonarr.records.set(title.id, title);
  return { owner, series, season, episodes, title };
}

function row(title: LegacyTitle) {
  return harness.database().legacyTitle.findUnique({ where: { id: title.id } });
}

function requests(mediaIds: string[]) {
  return harness.database().mediaRequest.findMany({
    where: { mediaId: { in: mediaIds }, active: true },
    orderBy: { mediaId: "asc" },
  });
}

test("reports what is ready without changing anything", async () => {
  const { title, series } = await show();

  const report = await handOverLegacyTitles(context(), REPORT);

  expect(report.errors).toEqual([]);
  expect(report.titles).toEqual([
    {
      id: title.id,
      title: "Harbour",
      state: "ready",
      reason: "Fully downloaded",
    },
  ]);
  expect(sonarr.released).toEqual([]);
  expect(await requests([series.id])).toEqual([]);
});

test("hands over only the titles that were named", async () => {
  const { title, series } = await show();
  const other = await show();

  await handOverLegacyTitles(context(), {
    releaseAll: false,
    chosen: new Set([title.id]),
  });

  expect(sonarr.released).toEqual([title.id]);
  expect(await row(title)).toMatchObject({ state: "handed_over" });
  expect(await row(other.title)).toMatchObject({ state: "ready" });
  expect(await requests([series.id])).toMatchObject([
    { origin: "handover", direct: true, includeFutureEpisodes: true },
  ]);
});

test("a finished show is handed over without following it", async () => {
  const { title, series } = await show({ continuing: false });
  await handOverLegacyTitles(context(), ALL);
  expect(await row(title)).toMatchObject({
    state: "handed_over",
    followRequestId: null,
  });
  expect(await requests([series.id])).toEqual([]);
});

test("a handover that stopped halfway keeps Media waiting, then finishes once", async () => {
  const { title, series, episodes } = await show({
    missing: [{ season: 1, episode: 2 }],
  });
  await handOverLegacyTitles(context(), ALL);
  now = new Date(now.getTime() + 15 * DAY);
  sonarr.failRelease = true;

  const failed = await handOverLegacyTitles(context(), ALL);

  expect(failed.errors).toEqual([
    { id: title.id, message: "Sonarr did not answer" },
  ]);
  expect(await row(title)).toMatchObject({ state: "releasing" });
  const episode = episodes[1];
  if (episode === undefined) throw new Error("Fixture episode missing");
  const { profile } = await harness.fixture();
  await harness.database().mediaIntent.updateMany({
    where: { mediaId: episode.id },
    data: { profileId: profile.id },
  });
  expect(await reconcile(episode.id)).toMatchObject({
    status: "waiting",
    reason: "legacy_app_arriving",
  });

  sonarr.failRelease = false;
  // Even an operator's report finishes what was already under way.
  await handOverLegacyTitles(context(), REPORT);

  expect(sonarr.released).toEqual([title.id]);
  const wanted = await requests([series.id, episode.id]);
  expect(wanted).toHaveLength(2);
  expect(wanted.map((request) => request.origin)).toEqual([
    "handover",
    "handover",
  ]);
  const settled = await row(title);
  expect(settled).toMatchObject({ state: "handed_over" });
  expect(settled?.followRequestId).toBe(
    wanted.find((request) => request.mediaId === series.id)?.id,
  );
  // It reaches for a tracker, which this fixture does not have.
  await expect(reconcile(episode.id)).rejects.toThrow("tracker call");
});

test("Sonarr keeps looking for recent episodes, for two weeks", async () => {
  const { title } = await show({ missing: [{ season: 1, episode: 2 }] });
  await handOverLegacyTitles(context(), ALL);
  expect(await row(title)).toMatchObject({
    state: "arriving",
    reason: "Waiting for 1 episode",
  });
  now = new Date(now.getTime() + 13 * DAY);
  await handOverLegacyTitles(context(), ALL);
  expect(sonarr.released).toEqual([]);
  now = new Date(now.getTime() + 2 * DAY);
  await handOverLegacyTitles(context(), ALL);
  expect(sonarr.released).toEqual([title.id]);
});

test("asking for more in Seerr returns the title to Sonarr until it arrives", async () => {
  const { title } = await show();
  await handOverLegacyTitles(context(), ALL);
  sonarr.records.set(title.id, { ...title, queued: true });

  await handOverLegacyTitles(context(), ALL);

  expect(await row(title)).toMatchObject({
    state: "arriving",
    reason: "Downloading",
  });
  sonarr.records.set(title.id, title);
  await handOverLegacyTitles(context(), ALL);
  expect(await row(title)).toMatchObject({ state: "handed_over" });
  expect(sonarr.released).toEqual([title.id, title.id]);
});

test("a file Media has not scanned yet keeps the title with Sonarr", async () => {
  const { title } = await show();
  sonarr.paths.set(Number(title.id.split(":")[1]), ["/tv/Harbour/new.mkv"]);
  await handOverLegacyTitles(context(), ALL);
  expect(await row(title)).toMatchObject({
    state: "arriving",
    reason: "Media has not seen 1 of its files yet",
  });
  expect(sonarr.released).toEqual([]);
});

test("a download Media already started takes the title from Sonarr", async () => {
  const f = await harness.fixture();
  const { title, episodes } = await show({ queued: true });
  const episode = episodes[0];
  if (episode === undefined) throw new Error("Fixture episode missing");
  const db = harness.database();
  await db.mediaIntent.create({ data: { mediaId: episode.id } });
  const attempt = await db.acquisitionAttempt.create({
    data: {
      releaseId: f.release.id,
      mediaIds: [episode.id],
      generations: { [episode.id]: 0 },
      operationId: crypto.randomUUID(),
      state: "selected",
      identityEvidence: {},
    },
  });
  await db.acquisitionReservation.create({
    data: { mediaId: episode.id, attemptId: attempt.id, generation: 0 },
  });
  await handOverLegacyTitles(context(), ALL);
  expect(await row(title)).toMatchObject({
    state: "handed_over",
    reason: "Media is already downloading it",
  });
});

test("an app that lists nothing changes nothing and is reported", async () => {
  const { title } = await show();
  await handOverLegacyTitles(context(), REPORT);
  sonarr.records.clear();
  const report = await handOverLegacyTitles(context(), ALL);
  expect(report.errors).toEqual([
    { id: "sonarr", message: expect.stringContaining("no titles") },
  ]);
  expect(await row(title)).toMatchObject({ state: "ready" });
});

test("a title deleted from Sonarr is no longer followed", async () => {
  const { title, series } = await show();
  const kept = await show();
  await handOverLegacyTitles(context(), ALL);
  sonarr.records.delete(title.id);
  const report = await handOverLegacyTitles(context(), ALL);
  expect(report.errors).toEqual([]);
  expect(await row(title)).toBeNull();
  expect(await requests([series.id])).toEqual([]);
  expect(await requests([kept.series.id])).toHaveLength(1);
});

test("the owner's own request keeps its choices and outlives the handover", async () => {
  const { title, series, owner } = await show();
  await commands().createRequest(owner, crypto.randomUUID(), {
    mediaId: series.id,
    subtitleLanguages: ["en"],
    includeSpecials: false,
    keepingPolicy: "keep",
  });
  await handOverLegacyTitles(context(), ALL);
  expect(await requests([series.id])).toMatchObject([
    { origin: "person", keepingPolicy: "keep", subtitleLanguages: ["en"] },
  ]);
  sonarr.records.delete(title.id);
  await show();
  await handOverLegacyTitles(context(), ALL);
  expect(await requests([series.id])).toHaveLength(1);
});

test("only what someone asked for themselves is listed and notified", async () => {
  const { series, owner } = await show();
  await handOverLegacyTitles(context(), ALL);
  const db = harness.database();
  const notified = async () => {
    await db.$transaction((tx) =>
      queueLifecycleNotifications(tx, {
        key: crypto.randomUUID(),
        kind: "media_available",
        epoch: 0,
        items: [{ mediaId: series.id, generation: 0 }],
      }),
    );
    return await db.notificationDelivery.count({
      where: { userId: owner.id, event: { mediaId: series.id } },
    });
  };
  expect(await notified()).toBe(0);

  await commands().createRequest(owner, crypto.randomUUID(), {
    mediaId: series.id,
    subtitleLanguages: [],
    includeSpecials: false,
  });

  expect(await requests([series.id])).toMatchObject([{ origin: "person" }]);
  expect(await notified()).toBe(1);
});

test("Maintainerr leaves only the owner's titles alone", async () => {
  const mine = await show();
  const kept = await show();
  const followed = await show();
  const db = harness.database();
  const bindings = [mine, kept, followed].map(
    ({ series, episodes }, index) => ({
      mediaId: episodes[0]?.id ?? "",
      ratingKey: `${String(series.tmdbId)}${String(index)}`,
      serverMachineId: "fixture-server",
      sectionKey: "2",
      filePath: `/data/tv/${String(index)}.mkv`,
    }),
  );
  await db.plexBinding.createMany({ data: bindings });
  await commands().createRequest(mine.owner, crypto.randomUUID(), {
    mediaId: mine.season.id,
    subtitleLanguages: [],
    includeSpecials: false,
    keepingPolicy: "temporary",
  });
  await db.mediaIntent.create({
    data: {
      mediaId: kept.series.id,
      libraryKeep: true,
      libraryPolicyExplicit: true,
      libraryPolicyActorId: kept.owner.id,
    },
  });
  // The scan keeps everything it finds, without anyone choosing to.
  await db.mediaIntent.create({
    data: {
      mediaId: followed.series.id,
      libraryKeep: true,
      libraryPolicyExplicit: true,
    },
  });

  await handOverLegacyTitles(context(), REPORT);
  const second = await handOverLegacyTitles(context(), REPORT);

  expect(excluded.toSorted()).toEqual(
    bindings.slice(0, 2).map((binding) => `9${binding.ratingKey}`),
  );
  expect(second.exclusions).toEqual({ added: 0, removed: 0 });

  await db.mediaRequest.updateMany({
    where: { mediaId: mine.season.id },
    data: { active: false },
  });
  await handOverLegacyTitles(context(), REPORT);
  expect(included).toEqual([`9${bindings[0]?.ratingKey ?? ""}`]);
});

function commands() {
  return new MediaRequestCommands(harness.database(), {
    keepDays: 30,
    sections: { movie: "1", series: "2" },
    serverMachineId: "fixture-server",
  });
}

async function reconcile(mediaId: string) {
  const db = harness.database();
  const operation = await db.operation.findFirstOrThrow({
    where: { targetId: mediaId, kind: "reconcile_media" },
  });
  const intent = await db.mediaIntent.findFirstOrThrow({ where: { mediaId } });
  return await createAcquisitionActivities(
    harness.context(),
  ).reconcileMediaIntent({
    operationId: operation.id,
    mediaId,
    generation: intent.generation,
  });
}
