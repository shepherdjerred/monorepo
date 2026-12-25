import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { ProviderAdmissionDeferred } from "#automation/providers.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import { createLinkCheckFacet, type MediaSchedule } from "./links.ts";
import { createWritableCheck } from "./writable.ts";

const harness = automationTestHarness();
const running: MediaSchedule[] = [
  { id: "media-due", paused: false },
  { id: "media-plex-presentation", paused: true },
];

function check(
  change: {
    schedules?: MediaSchedule[];
    found?: number;
    acquisition?: boolean;
    plexDown?: boolean;
    /** When the tracker is next free, for each time it is asked too early. */
    busyUntil?: Date[];
  } = {},
) {
  const context = harness.context((url) => {
    if (url.pathname.endsWith("auth/login"))
      return Promise.resolve(
        new Response("Ok.", { headers: { "set-cookie": "SID=fixture" } }),
      );
    if (url.pathname.endsWith("app/version"))
      return Promise.resolve(new Response("v5.1.2"));
    if (change.plexDown === true)
      return Promise.resolve(new Response(null, { status: 503 }));
    return Promise.resolve(
      Response.json({
        MediaContainer: {
          size: 1,
          Directory: [{ key: "1", title: "Movies", type: "movie" }],
        },
      }),
    );
  });
  const candidate: ProviderCandidate = {
    providerId: "knaben",
    providerReleaseId: "1",
    title: "The Office",
    sizeBytes: 1,
    seeders: 1,
    infoHash: "a".repeat(40),
    detailsUrl: "https://provider.fixture/1",
    download: { kind: "magnet", value: "magnet:" },
  };
  const busyUntil = [...(change.busyUntil ?? [])];
  const providers: MediaAutomationContext["providers"] = {
    withProvider: (id, work) => {
      const retryAt = busyUntil.shift();
      if (retryAt !== undefined)
        return Promise.reject(
          new ProviderAdmissionDeferred(id, retryAt, "cooldown"),
        );
      return work({
        search: () =>
          Promise.resolve(
            Array.from({ length: change.found ?? 1 }, () => candidate),
          ),
      });
    },
  };
  return createLinkCheckFacet(
    {
      ...context,
      providers,
      gates: {
        ...context.gates,
        acquisition: () => Promise.resolve(change.acquisition ?? true),
      },
    },
    () => Promise.resolve(change.schedules ?? running),
  ).checkMediaNetworkLinks();
}

beforeEach(async () => {
  const db = harness.database();
  await db.legacyTitle.deleteMany();
  await db.mediaProvider.upsert({
    where: { id: "knaben" },
    create: { id: "knaben", enabled: true },
    update: { enabled: true },
  });
});

test("nothing is reported while every link works", async () => {
  expect(await check()).toEqual([]);
});

test("each broken link is named, without hiding the others", async () => {
  const db = harness.database();
  await db.legacyTitle.create({
    data: {
      id: "sonarr:1",
      kind: "series",
      tmdbId: 1,
      title: "Harbour",
      state: "arriving",
      reason: "Downloading",
      arrivingSince: new Date(),
      updatedAt: new Date(Date.now() - 7_200_000),
    },
  });
  const failures = await check({
    found: 0,
    acquisition: false,
    plexDown: true,
    schedules: [{ id: "media-feeds", paused: true }],
  });
  expect(failures.map(({ link }) => link)).toEqual([
    "downloads",
    "tracker knaben",
    "Plex",
    "schedules",
    "handover",
  ]);
  expect(failures).toContainEqual({
    link: "schedules",
    message: "Paused: media-feeds",
  });
});

test("a tracker that is only waiting for its turn is not broken", async () => {
  const soon = new Date(Date.now() + 20);
  expect(await check({ busyUntil: [soon, soon] })).toEqual([]);
});

test("a tracker that stays out of reach is broken", async () => {
  const later = new Date(Date.now() + 3_600_000);
  expect(await check({ busyUntil: [later] })).toEqual([
    {
      link: "tracker knaben",
      message: `No turn before ${later.toISOString()}`,
    },
  ]);
});

test("subtitle sites are not searched for releases", async () => {
  await harness.database().mediaProvider.upsert({
    where: { id: "assrt" },
    create: { id: "assrt", enabled: true },
    update: { enabled: true },
  });
  expect(await check({ found: 0 })).toEqual([
    {
      link: "tracker knaben",
      message: "A search for a familiar title found nothing",
    },
  ]);
});

test("the library check writes nothing that stays", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "media-writable-"));
  try {
    const failures = await createWritableCheck({
      movies: root,
      tv: path.join(root, "missing"),
    }).checkMediaLibraryWritable();
    expect(failures.map(({ link }) => link)).toEqual(["TV library"]);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true });
  }
});
