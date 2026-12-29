import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { PrismaCalendarApplication } from "#infrastructure/library/views/calendar.ts";
import { CalendarQuerySchema } from "#shared/household/calendar.ts";
import { libraryMember } from "#infrastructure/library/views/library-test-support.ts";
import { queryFixtureDatabase } from "#testing/query-client.ts";

const harness = automationTestHarness();
const TODAY = "2026-12-22";
const settings = {
  serverMachineId: "fixture-server",
  sections: { movie: "1", series: "2" },
  today: () => TODAY,
};

function calendarService() {
  return new PrismaCalendarApplication(harness.database(), settings);
}

test("1 & 6: historical movies produce 0 TBA rows while genuinely unreleased movies appear only in view=tba", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  // Historical movies (1989–2019) with legacy fabricated date: null rows.
  for (const year of [1989, 1999, 2006, 2019]) {
    const movie = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: `${tag} Classic ${String(year)}`,
        year,
        availability: "wanted",
        intents: { create: { libraryKeep: true } },
      },
    });
    await db.mediaReleaseDate.create({
      data: {
        id: `${tag}:tba:${String(year)}`,
        mediaId: movie.id,
        region: "US",
        kind: "digital",
        date: null,
        precision: "unknown",
        observedAt: new Date(),
      },
    });
  }

  // Already-released 2026 movie (past date) with a legacy date: null row.
  const past2026 = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Released Earlier 2026`,
      year: 2026,
      availability: "wanted",
      intents: { create: { libraryKeep: true } },
    },
  });
  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:past-2026:theatrical`,
        mediaId: past2026.id,
        region: "US",
        kind: "theatrical",
        date: "2026-05-01",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:past-2026:tba`,
        mediaId: past2026.id,
        region: "US",
        kind: "physical",
        date: null,
        precision: "unknown",
        observedAt: new Date(),
      },
    ],
  });

  // Genuinely unreleased upcoming 2027 movie with date: null.
  const unreleased = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Announced 2027`,
      year: 2027,
      availability: "wanted",
      intents: { create: { libraryKeep: true } },
    },
  });
  await db.mediaReleaseDate.create({
    data: {
      id: `${tag}:unreleased:tba`,
      mediaId: unreleased.id,
      region: "US",
      kind: "theatrical",
      date: null,
      precision: "unknown",
      observedAt: new Date(),
    },
  });

  const service = calendarService();
  // Dated month must NEVER contain TBA items.
  const dated = await service.list(
    actor,
    CalendarQuerySchema.parse({ from: "2026-12-01", to: "2026-12-31" }),
  );
  expect(dated.events.filter((event) => event.title.startsWith(tag))).toEqual(
    [],
  );
  expect(dated.events.some((event) => event.date === null)).toBe(false);

  // Dedicated TBA tab returns ONLY the genuinely unreleased movie.
  const tba = await service.list(
    actor,
    CalendarQuerySchema.parse({ view: "tba", kind: "movie" }),
  );
  const matchingTba = tba.events.filter((event) => event.title.startsWith(tag));
  expect(matchingTba.map((event) => event.mediaId)).toEqual([unreleased.id]);
  expect(dated.tbaCount).toBeGreaterThanOrEqual(1);
});

test("2: TMDB re-releases (The Prestige 2006 with 2027 IMAX re-release) never appear in 2027", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();
  const prestige = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} The Prestige`,
      year: 2006,
      availability: "wanted",
      intents: { create: { libraryKeep: true } },
    },
  });
  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:prestige:2006`,
        mediaId: prestige.id,
        region: "US",
        kind: "theatrical",
        date: "2006-10-20",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:prestige:2027-imax`,
        mediaId: prestige.id,
        region: "US",
        kind: "theatrical",
        date: "2027-05-01",
        precision: "day",
        observedAt: new Date(),
      },
    ],
  });

  const service = calendarService();
  const may2027 = await service.list(
    actor,
    CalendarQuerySchema.parse({ from: "2027-05-01", to: "2027-05-31" }),
  );
  expect(
    may2027.events.filter((event) => event.mediaId === prestige.id),
  ).toEqual([]);

  const oct2006 = await service.list(
    actor,
    CalendarQuerySchema.parse({ from: "2006-10-01", to: "2006-10-31" }),
  );
  expect(
    oct2006.events.filter((event) => event.mediaId === prestige.id),
  ).toMatchObject([{ mediaId: prestige.id, date: "2006-10-20" }]);
});

test("3: series with episode-level keep-intents or owned published episodes surface upcoming airing episodes", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  // Case A: keep-intent sits only on an existing episode (not the parent series).
  const seriesA = await db.mediaItem.create({
    data: { kind: "series", title: `${tag} Episode-Kept Show` },
  });
  const seasonA = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season 1",
      parentId: seriesA.id,
      seasonNumber: 1,
    },
  });
  await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Pilot",
      parentId: seasonA.id,
      seasonNumber: 1,
      episodeNumber: 1,
      availability: "available",
      intents: { create: { libraryKeep: true } },
    },
  });
  const upcomingA = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Upcoming Ep 2",
      parentId: seasonA.id,
      seasonNumber: 1,
      episodeNumber: 2,
      availability: "wanted",
    },
  });

  // Case B: parent series has owned published episode + monitoring=true on series.
  const seriesB = await db.mediaItem.create({
    data: {
      kind: "series",
      title: `${tag} Owned Monitored Show`,
      intents: { create: { libraryKeep: false, monitoring: true } },
    },
  });
  const ownedEpB = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Owned Ep 1",
      parentId: seriesB.id,
      seasonNumber: 1,
      episodeNumber: 1,
      availability: "available",
      intents: { create: { libraryKeep: false, monitoring: true } },
    },
  });
  const assetB = await db.libraryAsset.create({
    data: {
      path: `/library/${tag}/owned-ep-1.mkv`,
      sizeBytes: 1_000_000n,
      properties: {},
      owned: true,
      state: "published",
    },
  });
  await db.assetCoverage.create({
    data: {
      assetId: assetB.id,
      mediaId: ownedEpB.id,
      edition: "default",
      current: true,
    },
  });
  const upcomingB = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Upcoming Ep 2B",
      parentId: seriesB.id,
      seasonNumber: 1,
      episodeNumber: 2,
      availability: "wanted",
    },
  });

  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:epA`,
        mediaId: upcomingA.id,
        region: "",
        kind: "episode",
        date: "2026-12-26",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:epB`,
        mediaId: upcomingB.id,
        region: "",
        kind: "episode",
        date: "2026-12-27",
        precision: "day",
        observedAt: new Date(),
      },
    ],
  });

  const page = await calendarService().list(
    actor,
    CalendarQuerySchema.parse({
      from: "2026-12-25",
      to: "2026-12-30",
      kind: "series",
    }),
  );
  const found = page.events
    .filter((event) => event.seriesTitle?.startsWith(tag))
    .map((event) => event.mediaId);
  expect(found).toEqual([upcomingA.id, upcomingB.id]);
});

test("4: owned items are hidden by default (includeOwned=false) and visible when includeOwned=true", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  const ownedMovie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Already Owned`,
      year: 2026,
      availability: "available",
      intents: { create: { libraryKeep: true } },
    },
  });
  const wantedMovie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Still Wanted`,
      year: 2026,
      availability: "wanted",
      intents: { create: { libraryKeep: true } },
    },
  });
  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:owned`,
        mediaId: ownedMovie.id,
        region: "US",
        kind: "digital",
        date: "2026-12-28",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:wanted`,
        mediaId: wantedMovie.id,
        region: "US",
        kind: "digital",
        date: "2026-12-28",
        precision: "day",
        observedAt: new Date(),
      },
    ],
  });

  const service = calendarService();
  const defaultPage = await service.list(
    actor,
    CalendarQuerySchema.parse({ from: "2026-12-28", to: "2026-12-28" }),
  );
  expect(
    defaultPage.events
      .filter((event) => event.title.startsWith(tag))
      .map((event) => event.mediaId),
  ).toEqual([wantedMovie.id]);

  const withOwned = await service.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2026-12-28",
      to: "2026-12-28",
      includeOwned: true,
    }),
  );
  expect(
    withOwned.events
      .filter((event) => event.title.startsWith(tag))
      .map((event) => event.mediaId)
      .sort(),
  ).toEqual([ownedMovie.id, wantedMovie.id].sort());
});

async function createTrackedSeries(
  db: ReturnType<typeof harness.database>,
  input: {
    title: string;
    seasonNumber: number;
    seasonTitle: string;
    seriesStatus?: string;
  },
) {
  const series = await db.mediaItem.create({
    data: {
      kind: "series",
      title: input.title,
      ...(input.seriesStatus === undefined
        ? {}
        : { seriesStatus: input.seriesStatus }),
      intents: { create: { libraryKeep: true } },
    },
  });
  const season = await db.mediaItem.create({
    data: {
      kind: "season",
      title: input.seasonTitle,
      parentId: series.id,
      seasonNumber: input.seasonNumber,
    },
  });
  return { series, season };
}

test("5: 8 episodes dropping on the same date collapse into 1 binge_drop event with expandable metadata", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();
  const { series, season } = await createTrackedSeries(db, {
    title: `${tag} Binge Show`,
    seasonNumber: 3,
    seasonTitle: "Season 3",
  });
  for (let ep = 1; ep <= 8; ep += 1) {
    const episode = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: `Chapter ${String(ep)}`,
        parentId: season.id,
        seasonNumber: 3,
        episodeNumber: ep,
        availability: "wanted",
      },
    });
    await db.mediaReleaseDate.create({
      data: {
        id: `${tag}:binge:${String(ep)}`,
        mediaId: episode.id,
        region: "",
        kind: "episode",
        date: "2026-12-29",
        precision: "day",
        observedAt: new Date(),
      },
    });
  }

  const page = await calendarService().list(
    actor,
    CalendarQuerySchema.parse({ from: "2026-12-29", to: "2026-12-29" }),
  );
  const matching = page.events.filter(
    (event) => event.rootMediaId === series.id,
  );
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({
    kind: "binge_drop",
    seriesTitle: `${tag} Binge Show`,
    seasonNumber: 3,
    episodeCount: 8,
    episodeRange: "E01–E08",
  });
  expect(matching[0]?.groupedEpisodes).toHaveLength(8);
  expect(matching[0]?.groupedEpisodes?.[0]?.title).toBe("Chapter 1");
  expect(matching[0]?.groupedEpisodes?.[7]?.title).toBe("Chapter 8");
});

test("7: SQL-level visibility and ownership filtering runs before pagination without short/empty pages", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  // 4 hidden/owned rows on earlier dates (Jan 1–4 2028) that precede visible rows.
  for (let index = 1; index <= 2; index += 1) {
    const hiddenSection = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: `${tag} Restricted ${String(index)}`,
        year: 2028,
        availability: "wanted",
        externalIds: { plexSectionId: "99" },
        intents: { create: { libraryKeep: true } },
      },
    });
    await db.mediaReleaseDate.create({
      data: {
        id: `${tag}:0-restricted-${String(index)}`,
        mediaId: hiddenSection.id,
        region: "US",
        kind: "digital",
        date: `2028-01-0${String(index)}`,
        precision: "day",
        observedAt: new Date(),
      },
    });
    const owned = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: `${tag} Owned ${String(index)}`,
        year: 2028,
        availability: "available",
        intents: { create: { libraryKeep: true } },
      },
    });
    await db.mediaReleaseDate.create({
      data: {
        id: `${tag}:1-owned-${String(index)}`,
        mediaId: owned.id,
        region: "US",
        kind: "digital",
        date: `2028-01-0${String(index + 2)}`,
        precision: "day",
        observedAt: new Date(),
      },
    });
  }

  // 3 visible non-owned rows on Jan 5–7 2028.
  const visibleIds: string[] = [];
  for (let index = 1; index <= 3; index += 1) {
    const movie = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: `${tag} Visible ${String(index)}`,
        year: 2028,
        availability: "wanted",
        intents: { create: { libraryKeep: true } },
      },
    });
    visibleIds.push(movie.id);
    await db.mediaReleaseDate.create({
      data: {
        id: `${tag}:2-visible-${String(index)}`,
        mediaId: movie.id,
        region: "US",
        kind: "digital",
        date: `2028-01-0${String(index + 4)}`,
        precision: "day",
        observedAt: new Date(),
      },
    });
  }

  const service = calendarService();
  // Limit=2 must return a FULL first page of 2 visible items (never short/empty!).
  const page1 = await service.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2028-01-01",
      to: "2028-01-10",
      limit: 2,
    }),
  );
  expect(page1.events).toHaveLength(2);
  expect(page1.totalCount).toBe(3);
  expect(page1.hasMore).toBe(true);
  expect(page1.nextCursor).not.toBeNull();
  expect(page1.events.map((event) => event.mediaId)).toEqual(
    visibleIds.slice(0, 2),
  );

  const page2 = await service.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2028-01-01",
      to: "2028-01-10",
      limit: 2,
      cursor: page1.nextCursor,
    }),
  );
  expect(page2.events).toHaveLength(1);
  expect(page2.totalCount).toBe(3);
  expect(page2.hasMore).toBe(false);
  expect(page2.nextCursor).toBeNull();
  expect(page2.events.map((event) => event.mediaId)).toEqual(
    visibleIds.slice(2),
  );

  // Offset past the end returns empty events while preserving totalCount and tbaCount in one CTE pass.
  const operations: string[] = [];
  const countedDb = queryFixtureDatabase(db, {
    query: {
      $allOperations({ model = "raw", operation, args, query }) {
        operations.push(`${model}.${operation}`);
        return query(args);
      },
    },
  });
  const countedCalendar = new PrismaCalendarApplication(countedDb, settings);
  const pastEnd = await countedCalendar.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2028-01-01",
      to: "2028-01-10",
      limit: 2,
      offset: 10,
    }),
  );
  expect(pastEnd.events).toEqual([]);
  expect(pastEnd.totalCount).toBe(3);
  expect(pastEnd.hasMore).toBe(false);
  // Two visibilityReader row locks plus ONE combined calendar CTE query.
  expect(operations.filter((op) => op === "raw.$queryRaw").length).toBe(3);

  // Hydrated page runs a single calendar CTE $queryRaw and never queries MediaIntent or MediaRequest.
  operations.length = 0;
  const hydrated = await countedCalendar.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2028-01-01",
      to: "2028-01-10",
      limit: 2,
    }),
  );
  expect(hydrated.events).toHaveLength(2);
  expect(operations.filter((op) => op === "raw.$queryRaw").length).toBe(3);
  expect(
    operations.some(
      (op) => op.startsWith("MediaIntent.") || op.startsWith("MediaRequest."),
    ),
  ).toBe(false);
});

test("8: status=available returns available releases even with default includeOwned=false", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  const availableMovie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Available Film`,
      year: 2026,
      availability: "available",
      intents: { create: { libraryKeep: true } },
    },
  });
  const missingMovie = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: `${tag} Missing Film`,
      year: 2026,
      availability: "wanted",
      intents: { create: { libraryKeep: true } },
    },
  });
  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:avail`,
        mediaId: availableMovie.id,
        region: "US",
        kind: "digital",
        date: "2026-12-23",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:missing`,
        mediaId: missingMovie.id,
        region: "US",
        kind: "digital",
        date: "2026-12-23",
        precision: "day",
        observedAt: new Date(),
      },
    ],
  });

  const service = calendarService();
  // Default status=all + includeOwned=false still hides owned/available items.
  const defaultPage = await service.list(
    actor,
    CalendarQuerySchema.parse({ from: "2026-12-23", to: "2026-12-23" }),
  );
  expect(
    defaultPage.events
      .filter((event) => event.title.startsWith(tag))
      .map((event) => event.mediaId),
  ).toEqual([missingMovie.id]);

  // Explicitly filtering status=available with default includeOwned=false returns available items.
  const availablePage = await service.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2026-12-23",
      to: "2026-12-23",
      status: "available",
      includeOwned: false,
    }),
  );
  expect(
    availablePage.events
      .filter((event) => event.title.startsWith(tag))
      .map((event) => event.mediaId),
  ).toEqual([availableMovie.id]);
});

test("9: undated Season 0 specials are excluded from tba_slots while regular undated episodes stay", async () => {
  const db = harness.database();
  const actor = await libraryMember(db, { sections: ["1", "2"] });
  const tag = crypto.randomUUID();

  const { series, season: specialsSeason } = await createTrackedSeries(db, {
    title: `${tag} Ongoing Series`,
    seasonNumber: 0,
    seasonTitle: "Specials",
    seriesStatus: "continuing",
  });
  const regularSeason = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season 2",
      parentId: series.id,
      seasonNumber: 2,
    },
  });
  const undatedSpecialDirect = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Undated Special Direct",
      parentId: specialsSeason.id,
      seasonNumber: 0,
      episodeNumber: 1,
      availability: "wanted",
    },
  });
  const undatedSpecialInherited = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Undated Special Inherited",
      parentId: specialsSeason.id,
      seasonNumber: null,
      episodeNumber: 2,
      availability: "wanted",
    },
  });
  const datedSpecial = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Holiday Special",
      parentId: specialsSeason.id,
      seasonNumber: 0,
      episodeNumber: 3,
      availability: "wanted",
    },
  });
  const undatedRegular = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Season 2 Premiere",
      parentId: regularSeason.id,
      seasonNumber: 2,
      episodeNumber: 1,
      availability: "wanted",
    },
  });

  await db.mediaReleaseDate.createMany({
    data: [
      {
        id: `${tag}:special-direct`,
        mediaId: undatedSpecialDirect.id,
        region: "",
        kind: "episode",
        date: null,
        precision: "unknown",
        observedAt: new Date(),
      },
      {
        id: `${tag}:special-inherited`,
        mediaId: undatedSpecialInherited.id,
        region: "",
        kind: "episode",
        date: null,
        precision: "unknown",
        observedAt: new Date(),
      },
      {
        id: `${tag}:special-dated`,
        mediaId: datedSpecial.id,
        region: "",
        kind: "episode",
        date: "2026-12-25",
        precision: "day",
        observedAt: new Date(),
      },
      {
        id: `${tag}:regular-tba`,
        mediaId: undatedRegular.id,
        region: "",
        kind: "episode",
        date: null,
        precision: "unknown",
        observedAt: new Date(),
      },
    ],
  });

  const service = calendarService();
  const tba = await service.list(
    actor,
    CalendarQuerySchema.parse({ view: "tba", kind: "series" }),
  );
  expect(
    tba.events
      .filter((event) => event.rootMediaId === series.id)
      .map((event) => event.mediaId),
  ).toEqual([undatedRegular.id]);

  // Dated Season 0 specials still appear on their confirmed air date.
  const dated = await service.list(
    actor,
    CalendarQuerySchema.parse({
      from: "2026-12-25",
      to: "2026-12-25",
      kind: "series",
    }),
  );
  expect(
    dated.events
      .filter((event) => event.rootMediaId === series.id)
      .map((event) => event.mediaId),
  ).toEqual([datedSpecial.id]);
});
