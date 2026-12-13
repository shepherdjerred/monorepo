import { expect, test, vi } from "vitest";
import type {
  CollectionDetail,
  LibraryEntry,
} from "#integrations/plex-presentation/client.ts";
import { IntegrationError } from "#integrations/http.ts";
import {
  compareCollections,
  smartFilter,
  type Section,
} from "./collections.ts";

const section: Section = {
  serverMachineId: "server",
  sectionId: "1",
  sectionType: "movie",
};
const chart: CollectionDetail = {
  ratingKey: "15",
  type: "collection",
  guid: "collection-15",
  title: "IMDb Popular",
  subtype: "movie",
  Label: [{ tag: "Kometa" }],
};
const entry: LibraryEntry = {
  type: "movie",
  ratingKey: "4",
  guid: "film",
  Guid: [{ id: "imdb://tt1234567" }],
};
const library = {
  collections: [chart],
  entries: [
    entry,
    {
      ...entry,
      ratingKey: "5",
      guid: "old",
      Guid: [{ id: "imdb://tt7654321" }],
    },
    { ...entry, ratingKey: "6", guid: "unknown", Guid: [] },
  ],
};

function fixture() {
  const keys = new Set(["5", "6"]);
  const setCollectionMembership = vi.fn(
    async (input: { member: string; present: boolean }) => {
      if (input.present) keys.add(input.member);
      else keys.delete(input.member);
    },
  );
  return {
    progress: vi.fn(),
    signal: new AbortController().signal,
    plex: {
      collection: async () => ({ memberKeys: new Set(keys), guid: chart.guid }),
      setCollectionMembership,
    },
    titles: async () => new Set(["imdb://tt1234567"]),
    client: {
      collection: async () => chart,
      metadata: async (_section: Section, member: LibraryEntry) => member,
    },
  };
}

test("comparison does not write, an authorized sync keeps the same collection and unresolved entries, then converges", async () => {
  const run = fixture();
  expect(await compareCollections(run, section, library)).toContainEqual({
    section: "movie",
    collection: "IMDb Popular",
    state: "different",
    additions: 1,
    removals: 1,
    unresolved: 1,
  });
  expect(run.plex.setCollectionMembership).not.toHaveBeenCalled();
  const authorizeWrite = vi.fn(() => Promise.resolve());
  const writer = { ...run, authorizeWrite };
  await compareCollections(writer, section, library);
  expect(run.plex.setCollectionMembership.mock.calls.map((c) => c[0])).toEqual([
    { serverMachineId: "server", collection: "15", member: "4", present: true },
    {
      serverMachineId: "server",
      collection: "15",
      member: "5",
      present: false,
    },
  ]);
  await compareCollections(writer, section, library);
  expect(authorizeWrite).toHaveBeenCalledTimes(2);
});

test("unmanaged, duplicate, failed source and re-bound items cannot be mutated", async () => {
  const run = { ...fixture(), authorizeWrite: () => Promise.resolve() };
  const unmarked = { ...chart, Label: [] };
  await compareCollections(
    { ...run, client: { ...run.client, collection: async () => unmarked } },
    section,
    library,
  );
  await compareCollections(run, section, {
    ...library,
    collections: [chart, chart],
  });
  const unavailable = await compareCollections(
    {
      ...run,
      titles: async () => {
        throw new IntegrationError("imdb", "unavailable");
      },
    },
    section,
    library,
  );
  expect(unavailable.find((c) => c.collection === chart.title)?.state).toBe(
    "source-unavailable",
  );
  await expect(
    compareCollections(
      {
        ...run,
        client: {
          ...run.client,
          metadata: async () => ({ ...entry, Guid: [] }),
        },
      },
      section,
      library,
    ),
  ).rejects.toThrow("conflict");
  await expect(
    compareCollections(
      {
        ...run,
        authorizeWrite: async () => {
          throw new Error("Kometa resumed");
        },
      },
      section,
      library,
    ),
  ).rejects.toThrow("Kometa resumed");
  expect(run.plex.setCollectionMembership).not.toHaveBeenCalled();
});

test("native smart filters distinguish newly released shows from recent episodes", () => {
  const show: Section = { ...section, sectionType: "show", sectionId: "2" };
  expect(smartFilter(section, false)).toContain(
    "originallyAvailableAt%3E%3E=-90d",
  );
  expect(smartFilter(show, false)).toContain(
    "show.originallyAvailableAt%3E%3E=-90d",
  );
  expect(smartFilter(show, true)).toBe(
    "server://server/com.plexapp.plugins.library/library/sections/2/all?type=2&sort=originallyAvailableAt%3Adesc&push=1&episode.originallyAvailableAt%3E%3E=-7d&pop=1",
  );
});
