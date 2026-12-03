import { expect, test } from "vitest";
import type { PlexItem } from "#integrations/plex.ts";
import { MOVIE_EDITION_REGISTRY } from "#shared/movie-editions/registry.ts";
import { PlexEpisodeHierarchySchema } from "#shared/plex-binding/contract.ts";
import { associationFixture } from "./test-fixture.ts";
import {
  matchCanonicalReplacementParts,
  matchReplacementParts,
  type CanonicalReplacementPartsInput,
  type ReplacementPartsInput,
} from "./replacement-parts.ts";

function hierarchy(item: PlexItem) {
  if (item.type !== "episode") return null;
  return PlexEpisodeHierarchySchema.parse({
    episode: {
      ratingKey: item.ratingKey,
      parentRatingKey: item.parentRatingKey,
      grandparentRatingKey: item.grandparentRatingKey,
      index: item.index,
      parentIndex: item.parentIndex,
    },
    season: {
      ratingKey: "900",
      type: "season",
      index: 1,
      parentRatingKey: "901",
    },
    show: { ratingKey: "901", type: "show", guids: ["tmdb://123"] },
  });
}

function fixture(kind: "movie" | "episode" = "movie", count = 1) {
  const f = associationFixture(kind, count);
  const access = f.input.access[0];
  const group = f.input.expected.newGroups[0];
  if (access === undefined || group === undefined)
    throw new Error("Fixture scope missing");
  const predecessor = { path: group.canonicalPath, sizeBytes: "128" };
  const candidate = {
    path: group.canonicalPath.replace(".mkv", " - New.mkv"),
    sizeBytes: "256",
  };
  const section = {
    sectionId: access.sectionId,
    sectionType: access.sectionType,
  };
  const members = f.input.canonicalTargets.map((target, index) => ({
    target,
    predecessor: { ratingKey: String(index + 10), partId: "500" },
  }));
  const inventory = f.items.map((item) => ({
    section,
    item: {
      ...item,
      Media: [
        { Part: [{ id: 500, file: predecessor.path, size: 128 }] },
        { Part: [{ id: 600, file: candidate.path, size: 256 }] },
      ],
    },
    hierarchy: hierarchy(item),
  }));
  return {
    access,
    predecessor,
    candidate,
    members,
    inventory,
  } satisfies ReplacementPartsInput;
}

test("two Plex Media versions can share a rating key while proving distinct exact Parts", () => {
  const f = fixture();
  expect(matchReplacementParts(f)).toEqual({
    status: "matched",
    members: [
      {
        scope: f.members[0]?.target.scope,
        predecessor: {
          ratingKey: "10",
          part: { id: "500", file: f.predecessor.path, sizeBytes: "128" },
        },
        candidate: {
          ratingKey: "10",
          part: { id: "600", file: f.candidate.path, sizeBytes: "256" },
        },
      },
    ],
  });
});

test("two Plex rating keys may separately expose the exact predecessor and candidate", () => {
  const f = fixture();
  const row = f.inventory[0];
  if (row === undefined) throw new Error("Fixture item missing");
  const inventory = [
    { ...row, item: { ...row.item, Media: row.item.Media.slice(0, 1) } },
    {
      ...row,
      item: { ...row.item, ratingKey: "11", Media: row.item.Media.slice(1) },
    },
  ];
  const result = matchReplacementParts({ ...f, inventory });
  expect(result).toMatchObject({
    status: "matched",
    members: [
      { predecessor: { ratingKey: "10" }, candidate: { ratingKey: "11" } },
    ],
  });
});

test.each([
  { role: "predecessor", missingIndex: 0 },
  { role: "candidate", missingIndex: 1 },
])(
  "reports an unobserved $role separately from protected evidence",
  ({ role, missingIndex }) => {
    const f = fixture();
    const inventory = f.inventory.map((row) => ({
      ...row,
      item: {
        ...row.item,
        Media: row.item.Media.filter(
          (_version, index) => index !== missingIndex,
        ),
      },
    }));
    expect(matchReplacementParts({ ...f, inventory })).toEqual({
      status: "missing",
      role,
    });
  },
);

test.each([
  {
    name: "duplicate path",
    change: { fileRole: "predecessor", id: 700 },
    reason: "ambiguous_item",
  },
  {
    name: "Part reused on another path",
    change: { fileRole: "candidate", id: 500 },
    reason: "ambiguous_item",
  },
  {
    name: "predecessor Part changed",
    change: { fileRole: "candidate", id: 600, predecessorId: "1000" },
    reason: "metadata_changed",
  },
  {
    name: "candidate size changed",
    change: { fileRole: "candidate", id: 600, size: 255 },
    reason: "metadata_changed",
  },
] as const)("protects $name", ({ change, reason }) => {
  const f = fixture();
  const file = f[change.fileRole];
  const size = "size" in change ? change.size : Number(file.sizeBytes);
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      Media: [
        ...row.item.Media.slice(0, 1),
        { Part: [{ file: file.path, size, id: change.id }] },
      ],
    },
  }));
  const predecessorId =
    "predecessorId" in change ? change.predecessorId : undefined;
  const members =
    predecessorId === undefined
      ? f.members
      : f.members.map((member) => ({
          ...member,
          predecessor: { ...member.predecessor, partId: predecessorId },
        }));
  expect(matchReplacementParts({ ...f, inventory, members })).toEqual({
    status: "protected",
    reason,
  });
});

test("a stacked Media file is not two independently selectable versions", () => {
  const f = fixture();
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      Media: [{ Part: row.item.Media.flatMap((version) => version.Part) }],
    },
  }));
  expect(matchReplacementParts({ ...f, inventory })).toEqual({
    status: "protected",
    reason: "unsupported_media_parts",
  });
});

test("an observed candidate without a reported size is protected", () => {
  const f = fixture();
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      Media: [
        ...row.item.Media.slice(0, 1),
        { Part: [{ id: 600, file: f.candidate.path }] },
      ],
    },
  }));
  expect(matchReplacementParts({ ...f, inventory })).toEqual({
    status: "protected",
    reason: "metadata_changed",
  });
});

test("a candidate Part observed on an unrelated file is protected", () => {
  const f = fixture();
  const row = f.inventory[0];
  if (row === undefined) throw new Error("Fixture item missing");
  const foreign = {
    ...row,
    item: {
      ...row.item,
      ratingKey: "11",
      Media: [
        { Part: [{ id: 600, file: "/data/movies/Other.mkv", size: 256 }] },
      ],
    },
  };
  expect(
    matchReplacementParts({ ...f, inventory: [...f.inventory, foreign] }),
  ).toEqual({
    status: "protected",
    reason: "ambiguous_item",
  });
});

test("both movies must have the selected registered edition", () => {
  const f = fixture();
  const edition = "directors_cut";
  const members: ReplacementPartsInput["members"] = f.members.map((member) => ({
    ...member,
    target: { ...member.target, scope: { ...member.target.scope, edition } },
  }));
  expect(matchReplacementParts({ ...f, members })).toEqual({
    status: "protected",
    reason: "metadata_changed",
  });
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      editionTitle: MOVIE_EDITION_REGISTRY[edition].plexLabel,
    },
  }));
  expect(matchReplacementParts({ ...f, members, inventory })).toMatchObject({
    status: "matched",
  });
});

test("a file in the wrong configured Plex section or with a conflicting identity is protected", () => {
  const f = fixture();
  expect(
    matchReplacementParts({
      ...f,
      inventory: f.inventory.map((row) => ({
        ...row,
        section: { ...row.section, sectionId: "2" },
      })),
    }),
  ).toEqual({ status: "protected", reason: "wrong_section" });
  expect(
    matchReplacementParts({
      ...f,
      inventory: f.inventory.map((row) => ({
        ...row,
        item: { ...row.item, Guid: [{ id: "tmdb://987" }] },
      })),
    }),
  ).toEqual({ status: "protected", reason: "unresolved_identity" });
});

test("a shared episode file must prove both versions for every exact member", () => {
  const f = fixture("episode", 2);
  const result = matchReplacementParts(f);
  expect(result).toMatchObject({
    status: "matched",
    members: [
      { predecessor: { ratingKey: "10" }, candidate: { ratingKey: "10" } },
      { predecessor: { ratingKey: "11" }, candidate: { ratingKey: "11" } },
    ],
  });
  const inventory = f.inventory.map((row) => ({
    ...row,
    hierarchy:
      row.hierarchy === null
        ? null
        : {
            ...row.hierarchy,
            season: { ...row.hierarchy.season, ratingKey: "902" },
          },
  }));
  expect(matchReplacementParts({ ...f, inventory })).toEqual({
    status: "protected",
    reason: "metadata_changed",
  });
  const first = f.inventory[0];
  if (first === undefined) throw new Error("Fixture episode missing");
  expect(matchReplacementParts({ ...f, inventory: [first] })).toEqual({
    status: "missing",
    role: "predecessor",
  });
});

function firstCopy() {
  const f = fixture("episode", 2);
  return {
    ...f,
    predecessor: null,
    members: f.members.map(({ target }) => ({ target, predecessor: null })),
    inventory: f.inventory.map((row) => ({
      ...row,
      item: { ...row.item, Media: row.item.Media.slice(1) },
    })),
  };
}

test("a first copy needs an exact candidate Part for every episode without a predecessor", () => {
  const f = firstCopy();
  expect(matchReplacementParts(f)).toMatchObject({
    status: "matched",
    members: f.members.map(({ target }, index) => ({
      scope: target.scope,
      predecessor: null,
      candidate: {
        ratingKey: String(10 + index),
        part: { id: "600", file: f.candidate.path, sizeBytes: "256" },
      },
    })),
  });
  expect(
    matchReplacementParts({ ...f, inventory: f.inventory.slice(1) }),
  ).toEqual({
    status: "missing",
    role: "candidate",
  });
});

test("a first-copy observation protects conflicting versions and inconsistent predecessor inputs", () => {
  const f = firstCopy();
  const withPredecessor = fixture("episode", 2);
  const inventory = f.inventory.map((row, index) => ({
    ...row,
    item: {
      ...row.item,
      Media: [
        ...row.item.Media,
        ...(withPredecessor.inventory[index]?.item.Media.slice(0, 1) ?? []),
      ],
    },
  }));
  expect(matchReplacementParts({ ...f, inventory })).toEqual({
    status: "protected",
    reason: "ambiguous_item",
  });
  expect(
    matchReplacementParts({ ...f, members: withPredecessor.members }),
  ).toEqual({
    status: "protected",
    reason: "scope_changed",
  });
  expect(
    matchReplacementParts({ ...f, predecessor: withPredecessor.predecessor }),
  ).toEqual({
    status: "protected",
    reason: "scope_changed",
  });
});

function canonicalFixture(kind: "movie" | "episode" = "movie", count = 1) {
  const f = fixture(kind, count);
  return {
    access: f.access,
    canonical: { path: f.predecessor.path, sizeBytes: f.candidate.sizeBytes },
    alias: f.candidate,
    members: f.members.map(({ target, predecessor }) => ({
      target,
      predecessor: { ...predecessor, sizeBytes: f.predecessor.sizeBytes },
    })),
    inventory: f.inventory.map((row) => ({
      ...row,
      item: {
        ...row.item,
        Media: row.item.Media.map((version) => ({
          Part: version.Part.map((part) => ({ ...part, size: 256 })),
        })),
      },
    })),
  } satisfies CanonicalReplacementPartsInput;
}

test("canonical availability can be verified while Plex also lists its exact alias", () => {
  const f = canonicalFixture();
  expect(matchCanonicalReplacementParts(f)).toMatchObject({
    status: "matched",
    members: [
      {
        canonical: { part: { file: f.canonical.path, id: "500" } },
        alias: { part: { file: f.alias.path, id: "600" } },
      },
    ],
  });
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: { ...row.item, Media: row.item.Media.slice(0, 1) },
  }));
  expect(matchCanonicalReplacementParts({ ...f, inventory })).toMatchObject({
    status: "matched",
    members: [{ canonical: { part: { file: f.canonical.path } }, alias: null }],
  });
});

test("an alias alone or exact prior Part size keeps canonical verification waiting", () => {
  const f = canonicalFixture();
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: { ...row.item, Media: row.item.Media.slice(1) },
  }));
  expect(matchCanonicalReplacementParts({ ...f, inventory })).toEqual({
    status: "missing",
    role: "canonical",
  });
  const cached = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      Media: row.item.Media.map((version, index) => ({
        Part: version.Part.map((part) => ({
          ...part,
          size: index === 0 ? 128 : 256,
        })),
      })),
    },
  }));
  expect(matchCanonicalReplacementParts({ ...f, inventory: cached })).toEqual({
    status: "missing",
    role: "canonical",
  });
  const members = f.members.map(({ target }) => ({ target }));
  expect(
    matchCanonicalReplacementParts({ ...f, inventory: cached, members }),
  ).toEqual({
    status: "protected",
    reason: "metadata_changed",
  });
});

test("canonical verification is complete per episode and refuses a reused alias Part", () => {
  const f = canonicalFixture("episode", 2);
  expect(
    matchCanonicalReplacementParts({ ...f, inventory: f.inventory.slice(1) }),
  ).toEqual({
    status: "missing",
    role: "canonical",
  });
  const inventory = f.inventory.map((row) => ({
    ...row,
    item: {
      ...row.item,
      Media: row.item.Media.map((version) => ({
        Part: version.Part.map((part) => ({ ...part, id: 500 })),
      })),
    },
  }));
  expect(matchCanonicalReplacementParts({ ...f, inventory })).toEqual({
    status: "protected",
    reason: "ambiguous_item",
  });
});
