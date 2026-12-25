import { expect, test } from "vitest";
import {
  DOWNLOAD_PROGRESS_MAX_AGE_MS,
  RemovalListSchema,
  RequestListSchema,
} from "#shared/api.ts";
import type { Availability, MediaItem } from "#shared/contract.ts";
import {
  CalendarEventSchema,
  type CalendarEvent,
} from "#shared/household/calendar.ts";
import { RequestInterestViewSchema } from "#shared/household/interests.ts";
import { leavingEntries, runStarted } from "#client/library/keep-run.ts";
import type { Interest, Request } from "#client/library/mine-model.ts";
import { leavingTitles } from "#client/library/removals.ts";
import {
  dayHeading,
  firstOfWeek,
  interestChecks,
  onTheWay,
  playedOf,
  soonestEntries,
  thisWeek,
  weekFrom,
} from "./model.ts";

const me = crypto.randomUUID();
const someoneElse = crypto.randomUUID();

type Asked = {
  root: { id: string; title: string };
  kind: MediaItem["kind"];
  availability: Availability;
  userId?: string;
  active?: boolean;
  season?: number;
  episode?: number;
  name?: string;
  download?: Request["download"];
  importProgress?: Request["importProgress"];
  arrivingFrom?: Request["arrivingFrom"];
  stuck?: Request["stuck"];
};

/** One row of `GET /requests`, for the film or series itself or a part. */
function request(asked: Asked): Request {
  const whole = asked.kind === "movie" || asked.kind === "series";
  const mediaId = whole ? asked.root.id : crypto.randomUUID();
  const [row] = RequestListSchema.parse([
    {
      id: crypto.randomUUID(),
      userId: asked.userId ?? me,
      mediaId,
      active: asked.active ?? true,
      subtitleLanguages: [],
      includeFutureEpisodes: false,
      includeSpecials: false,
      version: 1,
      media: {
        id: mediaId,
        kind: asked.kind,
        title: asked.name ?? asked.root.title,
        year: 2024,
        parentId: whole ? null : asked.root.id,
        seasonNumber: asked.season ?? null,
        episodeNumber: asked.episode ?? null,
        availability: asked.availability,
        version: 1,
      },
      rootMediaId: asked.root.id,
      rootTitle: asked.root.title,
      artwork: { posterPath: "/abcdefgh.jpg", backdropPath: null },
      download: asked.download,
      importProgress: asked.importProgress,
      arrivingFrom: asked.arrivingFrom,
      stuck: asked.stuck,
    },
  ]);
  if (row === undefined) throw new Error("No request was built");
  return row;
}

function title(name: string) {
  return { id: crypto.randomUUID(), title: name };
}

function interest(asked: Request, overrides: Partial<Interest> = {}): Interest {
  return RequestInterestViewSchema.parse({
    requestId: asked.id,
    mediaId: asked.mediaId,
    edition: "default",
    userId: asked.userId,
    title: asked.media.title,
    keepingPolicy: "temporary",
    interestState: "following",
    version: 1,
    interestRevision: 0,
    renewedAt: "2026-11-01T00:00:00.000Z",
    releasedAt: null,
    releaseReason: null,
    noticeEventId: crypto.randomUUID(),
    replyBy: null,
    noticeDeliveryState: "accepted",
    noticeReason: null,
    ...overrides,
  });
}

test("a check waits on the reader only while it is theirs, asked, and unanswered", () => {
  const shogun = request({
    root: title("Shōgun"),
    kind: "series",
    availability: "available",
  });
  const answered = request({
    root: title("Hacks"),
    kind: "series",
    availability: "available",
  });
  const neverAsked = request({
    root: title("Severance"),
    kind: "series",
    availability: "available",
  });
  const theirs = request({
    root: title("Bluey"),
    kind: "series",
    availability: "available",
    userId: someoneElse,
  });
  const requests = [shogun, answered, neverAsked, theirs];
  const checks = interestChecks(
    [
      interest(shogun),
      interest(answered, { interestState: "finished" }),
      interest(neverAsked, { noticeEventId: null }),
      // The owner's read also lists a managed profile's interests.
      interest(theirs),
    ],
    requests,
    me,
  );
  expect(checks.map((check) => check.name)).toEqual(["Shōgun"]);
  expect(checks[0]).toMatchObject({
    rootMediaId: shogun.rootMediaId,
    part: null,
    posterPath: "/abcdefgh.jpg",
  });
});

test("a check on a season names its series, once the requests say which", () => {
  const andor = title("Andor");
  const season = request({
    root: andor,
    kind: "season",
    availability: "available",
    season: 2,
    name: "Season 2",
  });
  const waiting = interest(season);
  expect(interestChecks([waiting], [season], me)[0]).toMatchObject({
    name: "Andor",
    part: "Season 2",
    rootMediaId: andor.id,
  });
  // While the requests are still on their way, the interest's own name.
  expect(interestChecks([waiting], [], me)[0]).toMatchObject({
    name: "Season 2",
    part: null,
    rootMediaId: season.mediaId,
  });
});

test("checks are ordered by how soon they are due, the undated last", () => {
  const rows = ["Late", "Undated", "Soon"].map((name) =>
    request({ root: title(name), kind: "movie", availability: "available" }),
  );
  const [late, undated, soon] = rows;
  if (late === undefined || undated === undefined || soon === undefined) {
    throw new Error("Three requests were built");
  }
  const checks = interestChecks(
    [
      interest(late, { replyBy: "2026-12-09T00:00:00.000Z" }),
      interest(undated),
      interest(soon, { replyBy: "2026-11-25T00:00:00.000Z" }),
    ],
    rows,
    me,
  );
  expect(checks.map((check) => check.name)).toEqual([
    "Soon",
    "Late",
    "Undated",
  ]);
});

test("what is on the way is the reader's own requests that have not arrived", () => {
  const titles = onTheWay(
    [
      request({
        root: title("Anora"),
        kind: "movie",
        availability: "searching",
      }),
      request({
        root: title("Dune"),
        kind: "movie",
        availability: "available",
      }),
      request({
        root: title("Heat"),
        kind: "movie",
        availability: "downloading",
        active: false,
      }),
      request({
        root: title("Bluey"),
        kind: "series",
        availability: "downloading",
        userId: someoneElse,
      }),
      request({
        root: title("Moonlight"),
        kind: "movie",
        availability: "removed",
      }),
      request({
        root: title("The Holdovers"),
        kind: "movie",
        availability: "quarantined",
      }),
    ],
    me,
    [],
  );
  expect(titles).toHaveLength(1);
  expect(titles[0]).toMatchObject({
    name: "Anora",
    posterPath: "/abcdefgh.jpg",
    stage: { label: "Looking for it", tone: "progress" },
    detail: "The film",
  });
});

test("a series counts its episodes, and the furthest of them says how far it is", () => {
  const severance = title("Severance");
  const episodes = (
    ["available", "available", "importing", "downloading", "wanted"] as const
  ).map((availability, index) =>
    request({
      root: severance,
      kind: "episode",
      availability,
      season: 2,
      episode: index + 1,
      name: `Episode ${String(index + 1)}`,
    }),
  );
  const [arriving] = onTheWay(
    [
      // The series' own row says nothing a list can trust.
      request({ root: severance, kind: "series", availability: "wanted" }),
      ...episodes,
    ],
    me,
    [],
  );
  expect(arriving).toMatchObject({
    name: "Severance",
    stage: { label: "Adding it to the library", tone: "progress" },
    detail: "2 of 5 episodes ready to watch",
  });

  // Every episode is there: nothing is on the way, whatever the series says.
  const bear = title("The Bear");
  expect(
    onTheWay(
      [
        request({ root: bear, kind: "series", availability: "wanted" }),
        request({
          root: bear,
          kind: "episode",
          availability: "available",
          season: 1,
          episode: 1,
        }),
      ],
      me,
      [],
    ),
  ).toEqual([]);
});

const DOWNLOAD_TIME = Date.parse("2026-11-28T00:00:00.000Z");
const SAMPLE = {
  progress: 0.62,
  etaSeconds: 480,
  observedAt: new Date(DOWNLOAD_TIME).toISOString(),
  transferGroup: 1,
} satisfies NonNullable<Request["download"]>;

test("Home uses only recent progress from the stage shown on the badge", () => {
  const arrival = title("Arrival");
  const film = request({
    root: arrival,
    kind: "movie",
    availability: "downloading",
    download: SAMPLE,
  });
  expect(onTheWay([film], me, [], DOWNLOAD_TIME)[0]?.download).toEqual({
    text: "62% complete · About 8 min left",
    expiresAt: DOWNLOAD_TIME + DOWNLOAD_PROGRESS_MAX_AGE_MS,
  });
  expect(
    onTheWay([film], me, [], DOWNLOAD_TIME + DOWNLOAD_PROGRESS_MAX_AGE_MS)[0]
      ?.download,
  ).toBeNull();
  expect(onTheWay([film], me, [], DOWNLOAD_TIME - 1)[0]?.download).toBeNull();
  expect(
    onTheWay(
      [{ ...film, media: { ...film.media, availability: "importing" } }],
      me,
      [],
      DOWNLOAD_TIME,
    )[0]?.download,
  ).toBeNull();
  expect(
    onTheWay(
      [{ ...film, download: { ...SAMPLE, progress: 0.999, etaSeconds: null } }],
      me,
      [],
      DOWNLOAD_TIME,
    )[0]?.download?.text,
  ).toBe("99% complete · ETA unavailable");
});

test("Home distinguishes an episode, a shared pack, and separate downloads", () => {
  const severance = title("Severance");
  const first = request({
    root: severance,
    kind: "episode",
    availability: "downloading",
    season: 2,
    episode: 1,
    download: SAMPLE,
  });
  const second = request({
    root: severance,
    kind: "episode",
    availability: "downloading",
    season: 2,
    episode: 2,
    download: SAMPLE,
  });
  expect(onTheWay([first], me, [], DOWNLOAD_TIME)[0]?.download?.text).toBe(
    "Season 2, episode 1 download · 62% complete · About 8 min left",
  );
  expect(
    onTheWay([first, second], me, [], DOWNLOAD_TIME)[0]?.download?.text,
  ).toBe("Shared pack download · 62% complete · About 8 min left");
  expect(
    onTheWay(
      [first, { ...second, download: { ...SAMPLE, transferGroup: 2 } }],
      me,
      [],
      DOWNLOAD_TIME,
    )[0]?.download?.text,
  ).toBe("2 episodes downloading");
  expect(
    onTheWay(
      [first, { ...second, download: undefined }],
      me,
      [],
      DOWNLOAD_TIME,
    )[0]?.download?.text,
  ).toBe("2 episodes downloading");
});

test("Home counts only movie editions with distinct verified transfers", () => {
  const arrival = title("Arrival");
  const first = request({
    root: arrival,
    kind: "movie",
    availability: "downloading",
    download: SAMPLE,
  });
  const second = request({
    root: arrival,
    kind: "movie",
    availability: "downloading",
  });
  expect(
    onTheWay([first, second], me, [], DOWNLOAD_TIME)[0]?.download?.text,
  ).toBe("62% complete · About 8 min left");
  expect(
    onTheWay(
      [first, { ...second, download: { ...SAMPLE, transferGroup: 2 } }],
      me,
      [],
      DOWNLOAD_TIME,
    )[0]?.download?.text,
  ).toBe("2 editions downloading");
});

test("a request for one season or episode says which", () => {
  const [season, episode] = onTheWay(
    [
      request({
        root: title("Andor"),
        kind: "season",
        availability: "importing",
        season: 2,
        name: "Season 2",
      }),
      request({
        root: title("Arcane"),
        kind: "episode",
        availability: "wanted",
        season: 2,
        episode: 9,
        name: "The Dirt Under Your Nails",
      }),
    ],
    me,
    [],
  );
  expect(season?.detail).toBe("Season 2");
  expect(episode?.detail).toBe(
    "Season 2, episode 9: The Dirt Under Your Nails",
  );
});

test("what is furthest along comes first, then by name", () => {
  const names = onTheWay(
    [
      request({ root: title("Wanted"), kind: "movie", availability: "wanted" }),
      request({
        root: title("Zed"),
        kind: "movie",
        availability: "downloading",
      }),
      request({
        root: title("Almost"),
        kind: "movie",
        availability: "importing",
      }),
      request({
        root: title("Arrival"),
        kind: "movie",
        availability: "downloading",
      }),
    ],
    me,
    [],
  ).map((entry) => entry.name);
  expect(names).toEqual(["Almost", "Arrival", "Zed", "Wanted"]);
});

test("a series counts only the episodes that can be played as ready to watch", () => {
  const severance = title("Severance");
  const episodes = (
    ["downloading", "quarantined", "removed", "available"] as const
  ).map((availability, index) =>
    request({
      root: severance,
      kind: "episode",
      availability,
      season: 2,
      episode: index + 1,
      name: `Episode ${String(index + 1)}`,
    }),
  );
  // One is coming, two are set aside or gone, one can be played.
  expect(onTheWay(episodes, me, [])[0]?.detail).toBe(
    "1 of 4 episodes ready to watch",
  );
  // With nothing played yet, none is ready: a set-aside episode is not.
  expect(onTheWay(episodes.slice(0, 2), me, [])[0]?.detail).toBe(
    "0 of 2 episodes ready to watch",
  );
  expect(
    onTheWay(
      [episodes[0], episodes[2]].flatMap((row) => row ?? []),
      me,
      [],
    )[0]?.detail,
  ).toBe("0 of 2 episodes ready to watch");
});

/** What the reader's interest in a request says, by request. */
function interestIn(asked: Request, interestState: Interest["interestState"]) {
  return interest(asked, { interestState, noticeEventId: null });
}

test("a request the reader let go of is not on the way, whatever its state", () => {
  const rows = (["following", "dropped", "finished", "expired"] as const).map(
    (interestState) => ({
      interestState,
      row: request({
        root: title(`Was ${interestState}`),
        kind: "movie",
        availability: "searching",
      }),
    }),
  );
  const interests = rows.map(({ row, interestState }) =>
    interestIn(row, interestState),
  );
  // The request itself stays active: letting go does not clear it.
  expect(rows.every(({ row }) => row.active)).toBe(true);
  expect(
    onTheWay(
      rows.map(({ row }) => row),
      me,
      interests,
    ).map((entry) => entry.name),
  ).toEqual(["Was following"]);
});

test("a request with no interest of its own is still on the way", () => {
  const film = request({
    root: title("Anora"),
    kind: "movie",
    availability: "searching",
  });
  expect(onTheWay([film], me, []).map((entry) => entry.name)).toEqual([
    "Anora",
  ]);
});

test("a stuck title says why, unless another part of it is moving", () => {
  const sherlock = title("Sherlock");
  const stuck = {
    reason: "no_acceptable_release",
    since: "2026-12-23T20:00:00.000Z",
  };
  const waiting = request({
    root: sherlock,
    kind: "episode",
    availability: "wanted",
    season: 1,
    episode: 1,
    stuck,
  });
  const moving = request({
    root: sherlock,
    kind: "episode",
    availability: "downloading",
    season: 1,
    episode: 2,
  });
  expect(onTheWay([waiting], me, [])).toMatchObject([
    {
      stage: { label: "Not found yet", tone: "warn" },
      detail: "No download found that fits its quality profile.",
    },
  ]);
  expect(onTheWay([waiting, moving], me, [])).toMatchObject([
    { stage: { label: "Downloading", tone: "progress" } },
  ]);
  const stopped = request({
    root: sherlock,
    kind: "episode",
    availability: "downloading",
    season: 1,
    episode: 3,
    stuck: { ...stuck, reason: "coordinate_unmapped" },
  });
  expect(onTheWay([stopped], me, [])).toMatchObject([
    {
      stage: { tone: "warn" },
      detail: "Its download holds an episode number the catalog does not know.",
    },
  ]);
});

test("a title an old app is still fetching says so until it is there", () => {
  const [wanted, here] = (["wanted", "available"] as const).map(
    (availability) =>
      onTheWay(
        [
          request({
            root: title("Dune: Part Three"),
            kind: "movie",
            availability,
            arrivingFrom: "Radarr",
          }),
        ],
        me,
        [],
      ),
  );
  expect(wanted).toMatchObject([
    { stage: { label: "On its way through Radarr" } },
  ]);
  expect(here).toEqual([]);
});

test("post-download work replaces transfer progress and a blocked upgrade stays visible", () => {
  const film = title("Arrival");
  const cases = [
    { importProgress: { state: "checking" }, label: "Checking the download" },
    {
      importProgress: { state: "importing" },
      label: "Adding it to the library",
    },
    {
      importProgress: { state: "blocked", reason: "staging_conflict" },
      label: "Import blocked",
    },
  ] as const;
  for (const { importProgress, label } of cases) {
    const row = request({
      root: film,
      kind: "movie",
      availability:
        importProgress.state === "blocked" ? "available" : "downloading",
      importProgress,
      download: {
        progress: 0.61,
        etaSeconds: 480,
        observedAt: "2026-11-01T00:00:00.000Z",
        transferGroup: 0,
      },
    });
    expect(
      onTheWay([row], me, [], Date.parse("2026-11-01T00:00:00.000Z")),
    ).toMatchObject([{ name: "Arrival", stage: { label }, download: null }]);
  }
});

test("a series the reader let go of takes the episodes it covers with it", () => {
  const severance = title("Severance");
  const asked = request({
    root: severance,
    kind: "series",
    availability: "downloading",
  });
  const covered = [1, 2].map((episode) =>
    request({
      root: severance,
      kind: "episode",
      availability: "downloading",
      season: 2,
      episode,
    }),
  );
  const rows = [asked, ...covered];
  expect(onTheWay(rows, me, [interestIn(asked, "following")])).toHaveLength(1);
  for (const state of ["dropped", "finished"] as const) {
    expect(onTheWay(rows, me, [interestIn(asked, state)]), state).toEqual([]);
  }
});

test("a title with one request still followed keeps its covered episodes, and drops the one let go of", () => {
  const andor = title("Andor");
  // An episode asked for on its own, further along than anything else.
  const letGo = request({
    root: andor,
    kind: "episode",
    availability: "importing",
    season: 1,
    episode: 1,
  });
  const kept = request({
    root: andor,
    kind: "season",
    availability: "downloading",
    season: 2,
    name: "Season 2",
  });
  const covered = request({
    root: andor,
    kind: "episode",
    availability: "downloading",
    season: 2,
    episode: 3,
  });
  const [only, ...rest] = onTheWay([letGo, kept, covered], me, [
    interestIn(letGo, "dropped"),
    interestIn(kept, "following"),
  ]);
  expect(rest).toEqual([]);
  // Only what the reader still follows is counted: the dropped episode's
  // "importing" does not make the title look further along.
  expect(only).toMatchObject({
    name: "Andor",
    stage: { label: "Downloading", tone: "progress" },
  });
});

test("an episode asked for on its own is judged by its own interest", () => {
  const arcane = title("Arcane");
  const episode = request({
    root: arcane,
    kind: "episode",
    availability: "wanted",
    season: 2,
    episode: 9,
    name: "The Dirt Under Your Nails",
  });
  expect(
    onTheWay([episode], me, [interestIn(episode, "following")]),
  ).toHaveLength(1);
  expect(onTheWay([episode], me, [interestIn(episode, "dropped")])).toEqual([]);
});

function release(
  date: string | null,
  name: string,
  overrides: Partial<CalendarEvent> = {},
): CalendarEvent {
  return CalendarEventSchema.parse({
    id: `${name}:${String(date)}`,
    mediaId: crypto.randomUUID(),
    rootMediaId: crypto.randomUUID(),
    artwork: { posterPath: null, backdropPath: null },
    title: name,
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    kind: "digital",
    region: "US",
    date,
    precision: date === null ? "unknown" : "day",
    availability: "wanted",
    observedAt: null,
    ...overrides,
  });
}

test("this week is today and the six days after it, a day at a time", () => {
  const days = thisWeek(
    [
      release("2026-11-30", "Last day"),
      release("2026-11-24", "Today, later in the alphabet"),
      release("2026-11-24", "Another today"),
      release("2026-12-01", "A day too late"),
      release("2026-11-23", "Yesterday"),
      // The calendar lists these whatever range is asked for.
      release(null, "No date yet"),
    ],
    "2026-11-24",
  );
  expect(
    days.map((day) => [day.date, day.events.map((event) => event.title)]),
  ).toEqual([
    ["2026-11-24", ["Another today", "Today, later in the alphabet"]],
    ["2026-11-30", ["Last day"]],
  ]);
  expect(thisWeek([release(null, "No date yet")], "2026-11-24")).toEqual([]);
});

test("a long week shows its first releases and counts the rest", () => {
  const days = thisWeek(
    [
      release("2026-11-24", "A"),
      release("2026-11-24", "B"),
      release("2026-11-25", "C"),
      release("2026-11-26", "D"),
    ],
    "2026-11-24",
  );
  const { days: shown, more } = firstOfWeek(days, 3);
  expect(shown.map((day) => day.events.map((event) => event.title))).toEqual([
    ["A", "B"],
    ["C"],
  ]);
  expect(more).toBe(1);
  expect(firstOfWeek(days, 12)).toEqual({ days, more: 0 });
});

test("a day is named for how near it is, and by its date once it is not", () => {
  expect(dayHeading("2026-11-24", "2026-11-24", "en-US")).toEqual({
    name: "Today",
    date: "Tuesday, November 24",
  });
  expect(dayHeading("2026-11-25", "2026-11-24", "en-US")).toEqual({
    name: "Tomorrow",
    date: "Wednesday, November 25",
  });
  expect(dayHeading("2026-11-26", "2026-11-24", "en-US")).toEqual({
    name: "Thursday, November 26",
    date: null,
  });
  // Tomorrow is the next civil date, across a month and a year.
  expect(dayHeading("2027-01-01", "2026-12-31", "en-US").name).toBe("Tomorrow");
});

test("the week is today and the six days after it", () => {
  expect(weekFrom("2026-11-28")).toEqual({
    from: "2026-11-28",
    to: "2026-12-04",
  });
});

test("a stream says how many minutes of its length have played", () => {
  expect(playedOf(31 * 60_000, 51 * 60_000)).toBe("31 of 51 min");
  // Plex can report a position past the end.
  expect(playedOf(53 * 60_000, 51 * 60_000)).toBe("51 of 51 min");
});

/** Films leaving whole, a day apart, in the order given. */
function leaving(names: readonly string[]) {
  return leavingTitles(
    RemovalListSchema.parse(
      names.map((name, index) => {
        const mediaId = crypto.randomUUID();
        return {
          id: crypto.randomUUID(),
          mediaId,
          rootMediaId: mediaId,
          rootTitle: name,
          artwork: { posterPath: null, backdropPath: null },
          state: "grace_period",
          graceUntil: `2026-12-0${String(index + 1)}T00:00:00.000Z`,
          purgeAfter: null,
          media: { title: name, kind: "movie", version: 1 },
        };
      }),
    ),
  );
}

test("Home lists the three titles that leave first, and any other a keep-all has a report on", () => {
  const titles = leaving(["First", "Second", "Third", "Fourth", "Fifth"]);
  const names = (runs: Parameters<typeof leavingEntries>[1], listed = titles) =>
    soonestEntries(leavingEntries(listed, runs)).map((entry) => [
      entry.run?.title.name ?? entry.current?.name,
      entry.current === null ? "left the list" : "leaving",
    ]);
  expect(names(new Map())).toEqual([
    ["First", "leaving"],
    ["Second", "leaving"],
    ["Third", "leaving"],
  ]);

  // A run on a title further down keeps its report on the page.
  const fifth = titles[4];
  if (fifth === undefined) throw new Error("Five titles were built");
  const runs = runStarted(new Map(), fifth);
  expect(names(runs)).toEqual([
    ["First", "leaving"],
    ["Second", "leaving"],
    ["Third", "leaving"],
    ["Fifth", "leaving"],
  ]);
  // And still does once nothing of the title is listed any more.
  expect(names(runs, titles.slice(0, 2))).toEqual([
    ["First", "leaving"],
    ["Second", "leaving"],
    ["Fifth", "left the list"],
  ]);
});
