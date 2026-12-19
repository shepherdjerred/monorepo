import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  declaredLints,
  diffTables,
  expectedTables,
  findProblems,
  lintScriptProblems,
  loadInputs,
  type Manifest,
  parseCanonical,
  report,
  type RepoInputs,
} from "./check-rust-lints.ts";

const CANONICAL = parseCanonical(`
[lints.rust]
unsafe_code = "forbid"

[lints.clippy]
all = { level = "deny", priority = -1 }
dbg_macro = "deny"

[delta."packages/desk".lints.rust]
unsafe_code = "deny"
`);

const GOOD_TABLES = {
  rust: { unsafe_code: "forbid" },
  clippy: { all: { level: "deny", priority: -1 }, dbg_macro: "deny" },
};

const DESK_TABLES = { ...GOOD_TABLES, rust: { unsafe_code: "deny" } };
const DESK = [
  "packages/desk/Cargo.toml",
  { package: {}, lints: DESK_TABLES },
] as const;

function inputs(overrides: Partial<RepoInputs> = {}): RepoInputs {
  return {
    canonical: CANONICAL,
    manifests: new Map<string, Manifest>([
      ["packages/app/Cargo.toml", { package: {}, lints: GOOD_TABLES }],
      DESK,
    ]),
    lintScripts: new Map([
      ["packages/app", "cargo clippy --locked -- -D warnings"],
    ]),
    clippyConfigs: ["clippy.toml"],
    ...overrides,
  };
}

describe("expectedTables", () => {
  test("applies a tree's delta over the canonical table", () => {
    expect(expectedTables(CANONICAL, "packages/desk").rust).toEqual({
      unsafe_code: "deny",
    });
    expect(expectedTables(CANONICAL, "packages/app").rust).toEqual({
      unsafe_code: "forbid",
    });
  });
});

describe("diffTables", () => {
  const expected = expectedTables(CANONICAL, "packages/app");

  test("accepts an identical table", () => {
    expect(diffTables(expected, GOOD_TABLES)).toEqual([]);
  });

  test("reports a missing, changed and extra lint", () => {
    const problems = diffTables(expected, {
      rust: { unsafe_code: "deny" },
      clippy: {
        all: { level: "deny", priority: -1 },
        todo: "warn",
      },
    });
    expect(problems).toEqual([
      "rust.unsafe_code = deny differs from canonical forbid",
      "clippy.dbg_macro is missing (canonical: deny)",
      "clippy.todo = warn is not in the canonical table",
    ]);
  });

  test("a lowered priority is a difference", () => {
    expect(
      diffTables(expected, {
        ...GOOD_TABLES,
        clippy: {
          all: { level: "deny", priority: 0 },
          dbg_macro: "deny",
        },
      }),
    ).toHaveLength(1);
  });
});

describe("declaredLints", () => {
  test("tells a workspace table, a package table and a member apart", () => {
    expect(declaredLints({ workspace: { lints: { rust: {} } } })?.kind).toBe(
      "table",
    );
    expect(declaredLints({ lints: { rust: {} } })?.kind).toBe("table");
    expect(declaredLints({ lints: { workspace: true } })?.kind).toBe("member");
    expect(declaredLints({ package: {} })).toBeUndefined();
  });
});

describe("lintScriptProblems", () => {
  test("requires -D warnings and forbids lowering a level", () => {
    expect(lintScriptProblems("cargo clippy -- -D warnings")).toEqual([]);
    expect(lintScriptProblems("cargo clippy")).toHaveLength(1);
    expect(
      lintScriptProblems("cargo clippy -- -D warnings -A dead_code"),
    ).toHaveLength(1);
    expect(
      lintScriptProblems(
        "RUSTFLAGS=--cap-lints=warn cargo clippy -- -D warnings",
      ),
    ).toHaveLength(1);
    expect(lintScriptProblems("oxlint .")).toEqual([]);
  });
});

describe("findProblems", () => {
  test("passes when every root matches", () => {
    expect(findProblems(inputs())).toEqual([]);
  });

  test("fails when one manifest diverges", () => {
    const problems = findProblems(
      inputs({
        manifests: new Map<string, Manifest>([
          [
            "packages/app/Cargo.toml",
            {
              package: {},
              lints: { ...GOOD_TABLES, rust: { unsafe_code: "deny" } },
            },
          ],
          DESK,
        ]),
      }),
    );
    expect(problems).toEqual([
      "packages/app/Cargo.toml: rust.unsafe_code = deny differs from canonical forbid",
    ]);
  });

  test("fails when a clippy package has no lint table", () => {
    expect(
      findProblems(
        inputs({
          manifests: new Map<string, Manifest>([
            ["packages/app/Cargo.toml", { package: {} }],
            DESK,
          ]),
        }),
      ),
    ).toEqual([
      "packages/app/Cargo.toml: no [lints] or [workspace.lints] table",
    ]);
  });

  test("fails when a workspace member does not opt in", () => {
    const problems = findProblems(
      inputs({
        manifests: new Map<string, Manifest>([
          ["packages/app/Cargo.toml", { workspace: { lints: GOOD_TABLES } }],
          DESK,
          ["packages/app/crates/a/Cargo.toml", { package: {} }],
          [
            "packages/app/crates/b/Cargo.toml",
            { package: {}, lints: { workspace: true } },
          ],
        ]),
      }),
    );
    expect(problems).toEqual([
      "packages/app/crates/a/Cargo.toml: member of packages/app without `[lints] workspace = true`",
    ]);
  });

  test("fails on a second clippy.toml and a missing root one", () => {
    expect(
      findProblems(
        inputs({ clippyConfigs: ["clippy.toml", "packages/app/clippy.toml"] }),
      ),
    ).toEqual([
      "packages/app/clippy.toml: clippy thresholds live in the one root clippy.toml",
    ]);
    expect(findProblems(inputs({ clippyConfigs: [] }))).toEqual([
      "clippy.toml: the root clippy.toml is missing",
    ]);
  });

  test("a delta for a tree that is not a lint root fails", () => {
    expect(
      findProblems(
        inputs({
          manifests: new Map<string, Manifest>([
            ["packages/other/Cargo.toml", { package: {}, lints: GOOD_TABLES }],
          ]),
          lintScripts: new Map(),
        }),
      ),
    ).toContain(
      "canonical-lints.toml: delta for packages/desk, which is not a lint root",
    );
  });
});

describe("report", () => {
  test("prints one FAIL line per problem and a summary when the check fails", () => {
    const result = report(inputs({ clippyConfigs: [] }));
    expect(result.ok).toBe(false);
    expect(result.lines[0]).toBe(
      "FAIL clippy.toml: the root clippy.toml is missing",
    );
    expect(result.lines.at(-1)).toContain(
      "check-rust-lints: FAIL (1 problem(s))",
    );
  });

  test("prints a single OK line when every table matches", () => {
    const result = report(inputs());
    expect(result.ok).toBe(true);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toContain("check-rust-lints: OK");
  });
});

describe("loadInputs", () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    process.chdir(originalCwd);
  });

  test("the repository's own manifests match the canonical lint tables", async () => {
    process.chdir(path.resolve(import.meta.dirname, "..", "..", ".."));

    const loaded = await loadInputs();

    expect(loaded.manifests.size).toBeGreaterThan(0);
    expect(loaded.clippyConfigs).toContain("clippy.toml");
    expect(report(loaded).ok).toBe(true);
  });
});
