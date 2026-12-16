import { expect, test } from "vitest";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { sharedTvFileFixture } from "#automation/native-archive/fixtures/shared-tv.ts";
import type { NativePlexObservation } from "#shared/plex-binding/native.ts";
import { nativeCatalogObservationHarness } from "./query-budget.test-support.ts";

// External metadata is synthetic; the two-leaf group and interrupted scope use actual producers.
const catalog = nativeCatalogObservationHarness({
  fileFactory: (db) => () => sharedTvFileFixture(db, mappedPublicationFixture),
  section: { sectionId: "2", sectionType: "show" },
  buildItems: (entry) =>
    entry.targets.map((target, index) => {
      if (target.kind !== "episode")
        throw new Error("Actual shared TV target missing");
      const ratingKey = String(index + 1);
      return {
        kind: "episode",
        scope: target.scope,
        sectionId: "2",
        item: {
          type: "episode",
          ratingKey,
          guids: [],
          media: [{ parts: [{ id: "101", file: entry.canonicalPath }] }],
        },
        hierarchy: {
          episode: {
            ratingKey,
            parentRatingKey: "201",
            grandparentRatingKey: "301",
            index: target.coordinate.episodeNumber,
            parentIndex: target.coordinate.seasonNumber,
          },
          season: {
            ratingKey: "201",
            type: "season",
            index: target.coordinate.seasonNumber,
            parentRatingKey: "301",
            sectionId: "2",
          },
          show: {
            ratingKey: "301",
            type: "show",
            guids: target.references
              .map((ref) => `${ref.namespace}://${ref.value}`)
              .sort(),
            sectionId: "2",
          },
        },
      };
    }),
});
function first(value: NativePlexObservation) {
  const entry = value.compensationCatalog?.[0];
  const item = entry?.items[0];
  if (entry === undefined || item?.kind !== "episode")
    throw new Error("Actual shared episode fixture missing");
  return { entry, item };
}
test("complete shared TV catalog or complete absence preserves both physical candidates", () => {
  const observation = catalog.observation();
  expect(first(observation).entry.items).toHaveLength(2);
  expect(() => catalog.assertProof(observation)).not.toThrow();
  const absent = structuredClone(observation);
  first(absent).entry.items = [];
  expect(() => catalog.assertProof(absent)).not.toThrow();
  expect(
    first(observation).entry.compatiblePhysicalCandidates.map(
      (value) => value.role,
    ),
  ).toEqual(["predecessor", "successor"]);
});
test("foreign show GUID cannot authorize matching episode coordinates and path", () => {
  const wrongShow = structuredClone(catalog.observation());
  first(wrongShow).item.hierarchy.show.guids = ["tmdb://999999999999"];
  expect(() => catalog.assertProof(wrongShow)).toThrow(
    "episode/season/show chain changed",
  );
});
test("emitted episode, season and show sections each belong to the configured section", () => {
  for (const level of ["episode", "season", "show"] as const) {
    const foreign = structuredClone(catalog.observation());
    const { item } = first(foreign);
    if (level === "episode") item.sectionId = "999";
    else item.hierarchy[level].sectionId = "999";
    expect(() => catalog.assertProof(foreign)).toThrow();
  }
});
test("partial and duplicate per-target observations cannot authorize a shared physical group", () => {
  const partial = structuredClone(catalog.observation());
  first(partial).entry.items.pop();
  expect(() => catalog.assertProof(partial)).toThrow();
  const duplicate = structuredClone(catalog.observation());
  const { entry, item } = first(duplicate);
  entry.items[1] = structuredClone(item);
  expect(() => catalog.assertProof(duplicate)).toThrow();
});
