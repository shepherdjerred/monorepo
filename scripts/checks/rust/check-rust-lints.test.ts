import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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

  test("checks nested Cargo.toml when a clippy package keeps its crate in a subdirectory", () => {
    expect(
      findProblems(
        inputs({
          manifests: new Map<string, Manifest>([
            ["packages/app/Cargo.toml", { package: {}, lints: GOOD_TABLES }],
            DESK,
            ["packages/cross/samples/rust/Cargo.toml", { package: {} }],
          ]),
          lintScripts: new Map([
            ["packages/app", "cargo clippy --locked -- -D warnings"],
            [
              "packages/cross",
              "cd samples/rust && cargo clippy --all-targets --locked -- -D warnings",
            ],
          ]),
        }),
      ),
    ).toEqual([
      "packages/cross/samples/rust/Cargo.toml: no [lints] or [workspace.lints] table",
    ]);
  });

  test("does not report a missing Cargo.toml when a clippy subdir only holds opted-in workspace members", () => {
    expect(
      findProblems(
        inputs({
          manifests: new Map<string, Manifest>([
            ["packages/app/Cargo.toml", { workspace: { lints: GOOD_TABLES } }],
            DESK,
            [
              "packages/app/sub/crates/a/Cargo.toml",
              { package: {}, lints: { workspace: true } },
            ],
          ]),
          lintScripts: new Map([
            ["packages/app", "cargo clippy --locked -- -D warnings"],
            ["packages/app/sub", "cargo clippy --locked -- -D warnings"],
          ]),
        }),
      ),
    ).toEqual([]);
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

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const CANONICAL_PATH = path.join(
  REPO_ROOT,
  "scripts/checks/rust/canonical-lints.toml",
);

async function canonicalLintSections(): Promise<string> {
  const raw = await Bun.file(CANONICAL_PATH).text();
  const deltaStart = raw.indexOf("\n[delta.");
  return (deltaStart === -1 ? raw : raw.slice(0, deltaStart)).trim();
}

async function createFixtureCrate(
  prefix: string,
  libSource: string,
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  const lints = await canonicalLintSections();
  await Bun.write(
    path.join(dir, "Cargo.toml"),
    [
      "[package]",
      'name = "rust-lint-fixture"',
      'version = "0.1.0"',
      'edition = "2024"',
      "publish = false",
      "",
      lints,
      "",
    ].join("\n"),
  );
  await Bun.write(path.join(dir, "src/lib.rs"), libSource);
  return dir;
}

describe("real cargo clippy and rustfmt fixtures", () => {
  test("negative fixture: cargo clippy rejects seeded violations under canonical-lints.toml", async () => {
    const blanketAllow = ["#[", "allow(dead_code)]"].join("");
    const scratch = await createFixtureCrate(
      "rust-negative-clippy-",
      [
        "use std::path::PathBuf;",
        "",
        blanketAllow,
        "pub fn seeded_violations(value: i32) -> i32 {",
        "    let _ = dbg!(value);",
        "    let _ = Some(value).unwrap();",
        "    let mut buf = String::new();",
        '    buf.push_str(&format!("{value}"));',
        '    let mut p = PathBuf::from("a");',
        '    p.push("/b");',
        "    let mut unread = Vec::new();",
        "    unread.push(buf.len() + p.as_os_str().len());",
        "    unsafe {",
        "        todo!()",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    try {
      const result = Bun.spawnSync(
        [
          "cargo",
          "clippy",
          "--offline",
          "--all-targets",
          "--",
          "-D",
          "warnings",
        ],
        { cwd: scratch, windowsHide: true },
      );
      const stderr = new TextDecoder().decode(result.stderr);
      expect(result.exitCode).not.toBe(0);
      expect(stderr).toContain("dbg_macro");
      expect(stderr).toContain("unwrap_used");
      expect(stderr).toContain("allow_attributes");
      expect(stderr).toContain("format_push_string");
      expect(stderr).toContain("path_buf_push_overwrite");
      expect(stderr).toContain("collection_is_never_read");
      expect(stderr).toContain("unsafe-code");
      expect(stderr).toContain("todo");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 30_000);

  test("negative and positive fixtures: cargo fmt --check and cargo clippy enforce formatting and accept clean Rust", async () => {
    const unformatted = await createFixtureCrate(
      "rust-negative-fmt-",
      "pub const fn add(a:i32,b:i32)->i32{a+b}\n",
    );
    try {
      const badFmt = Bun.spawnSync(["cargo", "fmt", "--all", "--", "--check"], {
        cwd: unformatted,
        windowsHide: true,
      });
      expect(badFmt.exitCode).not.toBe(0);
    } finally {
      await rm(unformatted, { recursive: true, force: true });
    }

    const clean = await createFixtureCrate(
      "rust-positive-lint-",
      [
        "#[must_use]",
        "pub const fn add(a: i32, b: i32) -> i32 {",
        "    a + b",
        "}",
        "",
      ].join("\n"),
    );
    try {
      const goodFmt = Bun.spawnSync(
        ["cargo", "fmt", "--all", "--", "--check"],
        { cwd: clean, windowsHide: true },
      );
      const goodClippy = Bun.spawnSync(
        [
          "cargo",
          "clippy",
          "--offline",
          "--all-targets",
          "--",
          "-D",
          "warnings",
        ],
        { cwd: clean, windowsHide: true },
      );
      expect(goodFmt.exitCode).toBe(0);
      expect(goodClippy.exitCode).toBe(0);
    } finally {
      await rm(clean, { recursive: true, force: true });
    }
  }, 30_000);
});
