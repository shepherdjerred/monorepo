import type {
  HistoryEvent,
  HistoryRequest,
  HistorySnapshot,
} from "./history-snapshot.ts";

function resolve(request: HistoryRequest, data: HistorySnapshot) {
  const source = request.scope === "movie" ? "radarr" : "sonarr";
  const catalog = data.roots.filter(
    (root) =>
      root.source === source &&
      root.tmdb === request.tmdb &&
      (request.tvdb === null || request.tvdb === root.tvdb),
  );
  const instances = new Set(
    data.events
      .filter((row) => row.source === source)
      .map((row) => row.instance),
  );
  const matches = catalog.filter((root) => instances.has(root.instance));
  if (catalog.length === 0) return "missingCatalog" as const;
  if (matches.length === 0) return "unboundSource" as const;
  const [root] = matches;
  if (root === undefined || matches.length !== 1) return "ambiguous" as const;
  if (source === "radarr") return { root, leaves: new Set([root.id]) };
  const episodes = data.episodes.filter(
    (row) =>
      row.instance === root.instance &&
      row.parent === root.id &&
      request.seasons.includes(row.season),
  );
  if (
    episodes.length === 0 ||
    request.seasons.some(
      (season) => !episodes.some((row) => row.season === season),
    )
  )
    return "incompleteSeason" as const;
  const numbers = episodes.map((row) =>
    JSON.stringify([row.season, row.number]),
  );
  if (new Set(numbers).size !== numbers.length) return "ambiguous" as const;
  return { root, leaves: new Set(episodes.map((row) => row.id)) };
}

function summarizeTimes(times: number[]) {
  const ordered = times.toSorted((a, b) => a - b);
  const percentile = (fraction: number) =>
    ordered[Math.ceil(fraction * ordered.length) - 1] ?? null;
  return {
    samples: ordered.length,
    p50: percentile(0.5),
    p90: percentile(0.9),
  };
}

function activity(events: HistoryEvent[]) {
  return {
    grabs: events.filter((e) => e.action === "grabbed").length,
    failed: events.filter((e) => e.action === "downloadFailed").length,
    imports: events.filter((e) => e.action === "downloadFolderImported").length,
  };
}

type Target = Exclude<ReturnType<typeof resolve>, string>;

function timeline(target: Target, start: number, events: HistoryEvent[]) {
  const entries = events.flatMap((event) => {
    if (
      event.source !== target.root.source ||
      event.instance !== target.root.instance ||
      event.root !== target.root.id
    )
      return [];
    const leaf = event.source === "radarr" ? event.root : event.episode;
    const elapsed = Date.parse(event.at) - start;
    if (leaf === null || !target.leaves.has(leaf) || elapsed < 0) return [];
    return [{ ...event, leaf, seconds: Math.floor(elapsed / 1000) }];
  });
  const failed = new Set<string>();
  const imported = new Set<string>();
  let regrab = false,
    recovered = false;
  let complete: number | undefined;
  for (const event of entries) {
    switch (event.action) {
      case "downloadFailed":
        failed.add(event.leaf);
        break;
      case "grabbed":
        regrab ||= failed.has(event.leaf);
        break;
      case "downloadFolderImported":
        recovered ||= failed.has(event.leaf);
        imported.add(event.leaf);
        if (imported.size === target.leaves.size) complete ??= event.seconds;
        break;
    }
  }
  const firstImport = entries.find(
    (row) => row.action === "downloadFolderImported",
  );
  return {
    failed: failed.size > 0,
    regrab,
    recovered,
    complete,
    firstGrab: entries.find((row) => row.action === "grabbed")?.seconds,
    firstImport: firstImport?.seconds,
    quality: firstImport?.quality,
  };
}

/** A request can overlap other requests. Count it once per stage and keep
 * independent manager event totals separate. A later import is only a proxy. */
function scoreRequests(scope: HistoryRequest["scope"], data: HistorySnapshot) {
  const requests = data.requests.filter((row) => row.scope === scope);
  const excluded = {
    inactive: 0,
    undatedActive: 0,
    missingCatalog: 0,
    unboundSource: 0,
    ambiguous: 0,
    incompleteSeason: 0,
  };
  const observations: ReturnType<typeof timeline>[] = [];
  const firstImportQualities = new Map<number, number>();
  let retainedSearchOverlap = 0;
  for (const request of requests) {
    if (!request.active) {
      excluded.inactive++;
      continue;
    }
    if (request.requestedAt === null) {
      excluded.undatedActive++;
      continue;
    }
    if (
      data.searches.some(
        (row) =>
          row.scope === scope &&
          row.tmdb === request.tmdb &&
          (scope === "movie" ||
            (row.season !== null && request.seasons.includes(row.season))),
      )
    )
      retainedSearchOverlap++;
    const target = resolve(request, data);
    if (typeof target === "string") {
      excluded[target]++;
      continue;
    }
    const observation = timeline(
      target,
      Date.parse(request.requestedAt),
      data.events,
    );
    observations.push(observation);
    const quality = observation.quality;
    if (quality != null)
      firstImportQualities.set(
        quality,
        (firstImportQualities.get(quality) ?? 0) + 1,
      );
  }
  const times = (metric: "firstGrab" | "firstImport" | "complete") =>
    summarizeTimes(observations.flatMap((row) => row[metric] ?? []));
  return {
    requests: requests.length,
    activeDated: requests.length - excluded.inactive - excluded.undatedActive,
    retainedSearchOverlap,
    resolved: observations.length,
    excluded,
    stages: {
      withGrab: observations.filter((row) => row.firstGrab !== undefined)
        .length,
      withFailure: observations.filter((row) => row.failed).length,
      sameLeafRegrabAfterFailure: observations.filter((row) => row.regrab)
        .length,
      sameLeafImportAfterFailure: observations.filter((row) => row.recovered)
        .length,
      withImport: observations.filter((row) => row.firstImport !== undefined)
        .length,
      allCapturedLeavesImported: observations.filter(
        (row) => row.complete !== undefined,
      ).length,
    },
    firstImportManagerQualityIds: Object.fromEntries(firstImportQualities),
    secondsFromRequest: {
      firstGrab: times("firstGrab"),
      firstImport: times("firstImport"),
      allCapturedLeavesImported: times("complete"),
    },
  };
}

export function historyScorecard(snapshot: HistorySnapshot) {
  const data = {
    ...snapshot,
    events: snapshot.events.toSorted(
      (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.sequence - b.sequence,
    ),
  };
  return {
    evidence: "reviewed_seerr_and_legacy_activity",
    requests: data.requests.length,
    dated: data.requests.filter((row) => row.requestedAt !== null).length,
    retainedSearchTargets: data.searches.length,
    allManagerEvents: activity(data.events),
    movies: scoreRequests("movie", data),
    seasons: scoreRequests("season", data),
    limits: {
      timeline: "same_target_after_request_only",
      episodeCoverage: "captured_catalog_only",
      providerAlternativesAtRequest: "unobserved",
      operatorInterventions: "unobserved",
      wastedBytes: "unobserved",
      playableInPlex: "unverified",
      preferredTracks: "unverified",
    },
  };
}
