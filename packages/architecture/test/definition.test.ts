import { describe, expect, it } from "vitest";
import { resolveArchitecture } from "#src/definition.ts";

const boundary = {
  name: "domain-is-pure",
  comment: "why",
  from: "domain",
  to: ["server"],
};

describe("resolveArchitecture", () => {
  it("fills in the conventional defaults", () => {
    expect(resolveArchitecture({})).toEqual({
      sourceRoot: "src",
      tsConfigFileName: "tsconfig.json",
      boundaries: [],
      owners: [],
    });
  });

  it("accepts a well-formed boundary", () => {
    expect(resolveArchitecture({ boundaries: [boundary] }).boundaries).toEqual([
      boundary,
    ]);
  });

  it("rejects a layer name that could inject regular-expression syntax", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "domain|src" }],
      }),
    ).toThrow(/from/u);
    expect(() =>
      resolveArchitecture({ boundaries: [{ ...boundary, to: ["(server)"] }] }),
    ).toThrow(/to/u);
  });

  it("rejects redefining the always-on circular rule", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, name: "no-circular" }],
      }),
    ).toThrow(/always enforced/u);
  });

  it("rejects two boundaries sharing a name", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [boundary, { ...boundary, to: ["client"] }],
      }),
    ).toThrow(/duplicate boundary name/u);
  });

  it("rejects a boundary that forbids a layer from depending on itself", () => {
    expect(() =>
      resolveArchitecture({ boundaries: [{ ...boundary, to: ["domain"] }] }),
    ).toThrow(/same layer or contains it/u);
  });

  it("rejects a boundary with no target layers", () => {
    expect(() =>
      resolveArchitecture({ boundaries: [{ ...boundary, to: [] }] }),
    ).toThrow();
  });

  it("rejects a boundary with a repeated target layer", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, to: ["server", "server"] }],
      }),
    ).toThrow(/repeats a target layer/u);
  });

  it("rejects a boundary with no explanation", () => {
    expect(() =>
      resolveArchitecture({ boundaries: [{ ...boundary, comment: "" }] }),
    ).toThrow();
  });

  it("accepts a nested layer path", () => {
    expect(
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "lib/amazon", to: ["lib/venmo"] }],
      }).boundaries,
    ).toEqual([{ ...boundary, from: "lib/amazon", to: ["lib/venmo"] }]);
  });

  it("rejects a nested layer path with an empty segment", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "lib//amazon" }],
      }),
    ).toThrow(/from/u);
  });
});

const isolatedGroup = {
  name: "vendors-are-isolated",
  comment: "a vendor parser must not read another vendor's shape",
  layers: ["lib/amazon", "lib/venmo", "lib/usaa"],
};

describe("resolveArchitecture isolated groups", () => {
  it("expands a group into one boundary per member forbidding the others", () => {
    expect(
      resolveArchitecture({ isolatedGroups: [isolatedGroup] }).boundaries,
    ).toEqual([
      {
        name: "vendors-are-isolated-lib-amazon",
        comment: isolatedGroup.comment,
        from: "lib/amazon",
        to: ["lib/venmo", "lib/usaa"],
      },
      {
        name: "vendors-are-isolated-lib-venmo",
        comment: isolatedGroup.comment,
        from: "lib/venmo",
        to: ["lib/amazon", "lib/usaa"],
      },
      {
        name: "vendors-are-isolated-lib-usaa",
        comment: isolatedGroup.comment,
        from: "lib/usaa",
        to: ["lib/amazon", "lib/venmo"],
      },
    ]);
  });

  it("rejects a group of fewer than two layers", () => {
    expect(() =>
      resolveArchitecture({
        isolatedGroups: [{ ...isolatedGroup, layers: ["lib/amazon"] }],
      }),
    ).toThrow();
  });

  it("rejects a group that repeats a layer", () => {
    expect(() =>
      resolveArchitecture({
        isolatedGroups: [
          { ...isolatedGroup, layers: ["lib/amazon", "lib/amazon"] },
        ],
      }),
    ).toThrow(/repeats a layer/u);
  });

  it("rejects a generated name that collides with a hand-written boundary", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, name: "vendors-are-isolated-lib-amazon" }],
        isolatedGroups: [isolatedGroup],
      }),
    ).toThrow(/duplicate boundary name/u);
  });
});

describe("resolveArchitecture overlapping layers", () => {
  it("rejects a boundary that targets a layer containing its own source", () => {
    // `to: ^src/(lib)/` matches every file under `src/lib/amazon/`, so this
    // would report ordinary same-layer imports as cross-layer violations.
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "lib/amazon", to: ["lib"] }],
      }),
    ).toThrow(/same layer or contains it/u);
  });

  it("rejects a boundary that targets a descendant of its own source", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "lib", to: ["lib/amazon"] }],
      }),
    ).toThrow(/same layer or contains it/u);
  });

  it("rejects a boundary targeting both a layer and its descendant", () => {
    expect(() =>
      resolveArchitecture({
        boundaries: [{ ...boundary, from: "app", to: ["lib", "lib/amazon"] }],
      }),
    ).toThrow(/already covers it/u);
  });

  it("rejects an isolated group whose members overlap", () => {
    expect(() =>
      resolveArchitecture({
        isolatedGroups: [
          {
            name: "vendors-are-isolated",
            comment: "why",
            layers: ["lib", "lib/amazon"],
          },
        ],
      }),
    ).toThrow(/disjoint regions of the tree/u);
  });

  it("still accepts sibling nested layers", () => {
    expect(
      resolveArchitecture({
        isolatedGroups: [
          {
            name: "vendors-are-isolated",
            comment: "why",
            layers: ["lib/amazon", "lib/venmo"],
          },
        ],
      }).boundaries,
    ).toHaveLength(2);
  });
});

const owner = {
  name: "store-at-the-root",
  comment: "why",
  module: "infrastructure/store",
  allowedFrom: ["main", "server"],
};

describe("resolveArchitecture owners", () => {
  it("defaults to no other importers and enforces tests", () => {
    expect(
      resolveArchitecture({
        owners: [{ name: "o", comment: "why", module: "store" }],
      }).owners,
    ).toEqual([
      {
        name: "o",
        comment: "why",
        module: "store",
        allowedFrom: [],
        tests: "enforced",
      },
    ]);
  });

  it.each([
    ["an empty comment", { comment: "" }, /comment/u],
    ["a module with an extension", { module: "store.ts" }, /module/u],
    ["a pattern as importer", { allowedFrom: ["a|b"] }, /allowedFrom/u],
    ["an unknown test mode", { tests: "ignored" }, /tests/u],
    ["the circular rule name", { name: "no-circular" }, /always enforced/u],
    [
      "a repeated importer",
      { allowedFrom: ["main", "main"] },
      /repeats an allowed importer/u,
    ],
    [
      "the module itself as importer",
      { allowedFrom: ["infrastructure/store"] },
      /is the owned module or overlaps it/u,
    ],
    [
      "an importer containing the module",
      { allowedFrom: ["infrastructure"] },
      /is the owned module or overlaps it/u,
    ],
    [
      "an importer inside the module",
      { allowedFrom: ["infrastructure/store/rows"] },
      /is the owned module or overlaps it/u,
    ],
  ])("rejects %s", (_case, override, message) => {
    expect(() =>
      resolveArchitecture({ owners: [{ ...owner, ...override }] }),
    ).toThrow(message);
  });

  it("rejects a name already used by a boundary, a group member or an owner", () => {
    const duplicate = /duplicate rule name/u;
    expect(() =>
      resolveArchitecture({
        boundaries: [boundary],
        owners: [{ ...owner, name: boundary.name }],
      }),
    ).toThrow(duplicate);
    expect(() =>
      resolveArchitecture({
        isolatedGroups: [isolatedGroup],
        owners: [{ ...owner, name: "vendors-are-isolated-lib-amazon" }],
      }),
    ).toThrow(duplicate);
    expect(() =>
      resolveArchitecture({ owners: [owner, { ...owner, module: "queue" }] }),
    ).toThrow(duplicate);
  });

  it("accepts an exact file, dots included, as importer", () => {
    const allowedFrom = ["domain/intent.test-fixtures.ts", "main.tsx"];
    expect(
      resolveArchitecture({ owners: [{ ...owner, allowedFrom }] }).owners[0]
        ?.allowedFrom,
    ).toEqual(allowedFrom);
  });

  it.each([
    [
      "a file its stem already allows",
      ["main", "main.setup.ts"],
      /remove one/u,
    ],
    ["a file in an allowed layer", ["server", "server/a.ts"], /remove one/u],
    [
      "one of the module's own files",
      ["infrastructure/store.setup.ts"],
      /is the owned module or overlaps it/u,
    ],
    ["a dotted name that is no script", ["main.setup"], /allowedFrom/u],
    ["a file outside the package", ["../main.ts"], /allowedFrom/u],
  ])("rejects %s as importer", (_case, allowedFrom, message) => {
    expect(() =>
      resolveArchitecture({ owners: [{ ...owner, allowedFrom }] }),
    ).toThrow(message);
  });
});

describe("resolveArchitecture exemptions", () => {
  const strict = { ...boundary, from: "league", to: ["dares"] };
  const exempt = { ...strict, name: "for-tests", tests: "exempt" };

  it("accepts several boundaries from one layer, a nested one or a longer name", () => {
    const boundaries = [
      strict,
      { ...exempt, to: ["trpc"] },
      { ...strict, name: "nested", from: "league/api" },
      { ...strict, name: "longer-name", from: "league-tables" },
    ];
    expect(resolveArchitecture({ boundaries }).boundaries).toEqual(boundaries);
  });

  it.each([
    ["the same layer", exempt],
    ["a parent layer", { ...exempt, from: "league/api" }],
    ["a wider target", { ...exempt, to: ["dares/settlement"] }],
    ["type imports", { ...strict, name: "types", typeImports: "exempt" }],
  ])(
    "rejects an exemption that a stricter boundary cancels: %s",
    (_case, rule) => {
      // Order must not matter.
      for (const boundaries of [
        [strict, rule],
        [rule, strict],
      ]) {
        expect(() => resolveArchitecture({ boundaries })).toThrow(
          /but boundary .+domain-is-pure.+ without that exemption/u,
        );
      }
    },
  );

  it("accepts a nested boundary that is stricter than its parent's exemption", () => {
    expect(
      resolveArchitecture({
        boundaries: [exempt, { ...strict, from: "league/api" }],
      }).boundaries,
    ).toHaveLength(2);
  });

  it.each(["tests", "typeImports"])("rejects an unknown %s mode", (key) => {
    expect(() =>
      resolveArchitecture({ boundaries: [{ ...boundary, [key]: "ignored" }] }),
    ).toThrow(new RegExp(key, "u"));
  });
});

describe("sourceRoots", () => {
  const sourceRoots = ["tests", "tools", "private_dot_config/mods"];

  it("keeps the declared roots and resolves the same way twice", () => {
    const resolved = resolveArchitecture({ sourceRoots });

    expect(resolved).toEqual({
      sourceRoots,
      tsConfigFileName: "tsconfig.json",
      boundaries: [],
      owners: [],
    });
    expect(resolveArchitecture(resolved)).toEqual(resolved);
  });

  it("accepts rule paths that name their source root", () => {
    expect(
      resolveArchitecture({
        sourceRoots,
        boundaries: [{ ...boundary, from: "tools", to: ["tests/e2e"] }],
      }).boundaries,
    ).toHaveLength(1);
  });

  it.each([
    [
      "a boundary source",
      { boundaries: [{ ...boundary, from: "e2e", to: ["tools"] }] },
    ],
    [
      "a boundary target",
      { boundaries: [{ ...boundary, from: "tools", to: ["e2e"] }] },
    ],
    [
      "a group member",
      {
        isolatedGroups: [
          { name: "apart", comment: "why", layers: ["tools/maps", "e2e"] },
        ],
      },
    ],
    ["an owned module", { owners: [{ ...boundary, module: "e2e" }] }],
    [
      "an allowed importer",
      {
        owners: [{ ...boundary, module: "tools/store", allowedFrom: ["e2e"] }],
      },
    ],
  ])("refuses %s that is in no source root", (_case, rules) => {
    expect(() => resolveArchitecture({ sourceRoots, ...rules })).toThrow(
      /names \\"e2e\\", which is in none of the source roots/u,
    );
  });

  it("refuses sourceRoot and sourceRoots together", () => {
    expect(() =>
      resolveArchitecture({ sourceRoot: "src", sourceRoots }),
    ).toThrow(/not both/u);
  });

  it.each([
    ["a repeated root", ["tools", "tools"]],
    ["a root inside another", ["tools", "tools/maps"]],
  ])("refuses %s", (_case, roots) => {
    expect(() => resolveArchitecture({ sourceRoots: roots })).toThrow(
      /same directory or one contains the other/u,
    );
  });

  it.each([
    ["one root", ["tools"]],
    ["the package root", [".", "tools"]],
    ["a parent directory", ["../other", "tools"]],
    ["regular-expression syntax", ["a|b", "tools"]],
  ])("refuses %s", (_case, roots) => {
    expect(() => resolveArchitecture({ sourceRoots: roots })).toThrow(
      /sourceRoots/u,
    );
  });
});
