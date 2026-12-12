import { IntegrationError } from "#integrations/http.ts";
import type { PlexClient } from "#integrations/plex.ts";
import type { PlexCollectionTarget } from "#integrations/plex-collections/contract.ts";
import type {
  CollectionDetail,
  LibraryEntry,
  PresentationClient,
} from "#integrations/plex-presentation/client.ts";
import {
  chartDefinitions,
  type Chart,
} from "#integrations/plex-presentation/charts.ts";
import type { CollectionComparison } from "#shared/plex-presentation/contract.ts";

export type Section = {
  serverMachineId: string;
  sectionId: string;
  sectionType: "movie" | "show";
};
export type PresentationRun = {
  signal: AbortSignal;
  progress: () => void;
  /** Only a worker with exclusive ownership can supply this capability. */
  authorizeWrite?: () => Promise<void>;
};

type CollectionRun = PresentationRun & {
  plex: Pick<PlexClient, "collection" | "setCollectionMembership">;
  client: Pick<PresentationClient, "collection" | "metadata">;
  titles: (chart: Chart) => Promise<Set<string>>;
};

export function smartFilter(section: Section, episodes: boolean) {
  const movie = section.sectionType === "movie";
  const field = episodes ? "episode." : movie ? "" : "show.";
  const query = new URLSearchParams({
    type: movie ? "1" : "2",
    sort: "originallyAvailableAt:desc",
    push: "1",
    [field + "originallyAvailableAt>>"]: episodes ? "-7d" : "-90d",
    pop: "1",
  });
  return `server://${section.serverMachineId}/com.plexapp.plugins.library/library/sections/${section.sectionId}/all?${query.toString()}`;
}

function chartId(entry: LibraryEntry, chart: Chart) {
  const pattern =
    chart.provider === "imdb"
      ? /^imdb:\/\/tt\d{7,12}$/u
      : /^tmdb:\/\/[1-9]\d*$/u;
  const ids = entry.Guid?.filter((g) => pattern.test(g.id));
  return ids?.length === 1 ? ids[0]?.id : undefined;
}

export function membership(
  entries: LibraryEntry[],
  chart: Chart,
  ids: Set<string>,
  current: Set<string>,
) {
  const missing = new Set(current);
  const changes: { entry: LibraryEntry; present: boolean }[] = [];
  let unresolved = 0;
  for (const entry of entries) {
    missing.delete(entry.ratingKey);
    const id = chartId(entry, chart);
    if (id === undefined) {
      unresolved++;
      continue;
    }
    const present = ids.has(id);
    if (current.has(entry.ratingKey) !== present)
      changes.push({ entry, present });
  }
  if (missing.size > 0) throw new IntegrationError("plex", "conflict");
  // Add first so Plex can retain the collection identity across a turnover.
  changes.sort((a, b) => Number(b.present) - Number(a.present));
  return { changes, unresolved };
}

function managed(found: CollectionDetail, title: string) {
  return (
    found.title === title &&
    found.Label?.some((l) => l.tag === "Kometa") === true
  );
}

async function reconcileChart(
  run: CollectionRun,
  input: {
    section: Section;
    found: CollectionDetail;
    chart: Chart;
    entries: LibraryEntry[];
    result: CollectionComparison;
  },
) {
  const { section, found, chart, entries, result } = input;
  const target: PlexCollectionTarget = {
    ...section,
    ratingKey: found.ratingKey,
    title: found.title,
  };
  const current = await run.plex.collection(target, run.signal);
  if (current.guid !== found.guid)
    throw new IntegrationError("plex", "conflict");
  let ids: Set<string>;
  try {
    ids = await run.titles(chart);
  } catch (error) {
    run.signal.throwIfAborted();
    if (!(error instanceof IntegrationError || error instanceof SyntaxError))
      throw error;
    result.state = "source-unavailable";
    return;
  }
  const { changes, unresolved } = membership(
    entries,
    chart,
    ids,
    current.memberKeys,
  );
  result.unresolved = unresolved;
  result.additions = changes.filter((c) => c.present).length;
  result.removals = changes.length - result.additions;
  result.state = changes.length === 0 ? "matched" : "different";
  if (run.authorizeWrite === undefined || changes.length === 0) return;
  for (const { entry, present } of changes) {
    const before = await run.client.collection(
      section,
      target.ratingKey,
      run.signal,
    );
    const fresh = await run.client.metadata(section, entry, run.signal);
    if (
      !managed(before, target.title) ||
      before.guid !== found.guid ||
      Number(before.smart ?? 0) !== 0 ||
      chartId(fresh, chart) !== chartId(entry, chart)
    )
      throw new IntegrationError("plex", "conflict");
    await run.authorizeWrite();
    await run.plex.setCollectionMembership(
      {
        serverMachineId: section.serverMachineId,
        collection: target.ratingKey,
        member: entry.ratingKey,
        present,
      },
      run.signal,
    );
    run.progress();
  }
  const after = await run.plex.collection(target, run.signal);
  if (
    after.guid !== found.guid ||
    changes.some((c) => after.memberKeys.has(c.entry.ratingKey) !== c.present)
  )
    throw new IntegrationError("plex", "outcome-unknown");
  result.state = "updated";
}

/** Plex evaluates relative-date smart filters itself. Preserve custom filters, art and preferences. */
export async function compareCollections(
  run: CollectionRun,
  section: Section,
  library: Awaited<ReturnType<PresentationClient["library"]>>,
) {
  const charts = chartDefinitions(section.sectionType);
  const smart =
    section.sectionType === "movie"
      ? ["Newly Released"]
      : ["Newly Released", "New Episodes"];
  const results: CollectionComparison[] = [];
  for (const title of [...smart, ...charts.keys()]) {
    run.signal.throwIfAborted();
    run.progress();
    const result: CollectionComparison = {
      section: section.sectionType,
      collection: title,
      state: "protected",
      additions: 0,
      removals: 0,
      unresolved: 0,
    };
    results.push(result);
    const matches = library.collections.filter((c) => c.title === title);
    const match = matches[0];
    if (matches.length !== 1 || match?.subtype !== section.sectionType)
      continue;
    const found = await run.client.collection(
      section,
      match.ratingKey,
      run.signal,
    );
    if (!managed(found, title)) continue;
    const chart = charts.get(title);
    if (chart === undefined) {
      if (
        Number(found.smart) === 1 &&
        found.content === smartFilter(section, title === "New Episodes")
      )
        result.state = "matched";
      continue;
    }
    if (Number(found.smart ?? 0) !== 0) continue;
    await reconcileChart(run, {
      section,
      found,
      chart,
      entries: library.entries,
      result,
    });
  }
  return results;
}
