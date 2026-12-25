import { describe, expect, test } from "vitest";

import type { WorkspaceTests } from "../../ci/test-manifest-schema.ts";
import {
  cargoPathDependencies,
  cargoPathErrors,
  compilesRust,
  crossings,
  parseManifest,
} from "./cargo-path-inputs.ts";

const WORKSPACES = [
  { name: "//", directory: "" },
  { name: "@demo/app", directory: "packages/app" },
  { name: "@demo/tracing", directory: "packages/tracing" },
];

/** `packages/errors` is a crate outside every workspace, as errors-rust is. */
const FILES = {
  "packages/app/Cargo.toml":
    '[dependencies]\ntracing = { path = "../tracing" }',
  "packages/app/src/main.rs": "",
  "packages/tracing/Cargo.toml": '[package]\nname = "tracing"',
  "packages/tracing/src/lib.rs": "",
  "packages/errors/Cargo.toml": '[package]\nname = "errors"',
  "packages/errors/src/lib.rs": "",
};
const TRACING = ["packages/tracing/Cargo.toml", "packages/tracing/src/lib.rs"];
const ERRORS = ["packages/errors/Cargo.toml", "packages/errors/src/lib.rs"];

/** The errors when `@demo/app#test` hashes only `hashed` outside its package. */
function errors(
  changed: Readonly<Record<string, string>>,
  hashed: readonly string[],
  tasks: readonly string[] = ["test"],
): string[] {
  const files: Record<string, string> = { ...FILES, ...changed };
  const names = Object.keys(files);
  const manifests = new Map(
    names
      .filter((file) => file.endsWith("Cargo.toml"))
      .map((file) => [file, parseManifest(file, files[file] ?? "")]),
  );
  return cargoPathErrors(
    crossings(manifests, cargoPathDependencies(manifests), WORKSPACES, names),
    [
      ...tasks.map((task) => ({
        taskId: `@demo/app#${task}`,
        package: "@demo/app",
        hashes: (file: string) => hashed.includes(file),
      })),
      // The other workspace hashes everything, so only the app can fail.
      {
        taskId: "@demo/tracing#test",
        package: "@demo/tracing",
        hashes: () => true,
      },
    ],
  );
}

const app = (manifest: string) => ({ "packages/app/Cargo.toml": manifest });
const TRACING_USES_ERRORS = '[dependencies]\nerrors = { path = "../errors" }';

describe("Cargo path dependencies outside the workspace", () => {
  test("fails each task that leaves the crate out, and names what is missing", () => {
    expect(errors({}, [], ["lint", "test"])).toEqual(
      ["lint", "test"].map(
        (task) =>
          `packages/app/Cargo.toml [dependencies] tracing: @demo/app#${task} compiles it without hashing packages/tracing/Cargo.toml and 1 more of its files`,
      ),
    );
    expect(errors({}, ["packages/tracing/Cargo.toml"])).toEqual([
      "packages/app/Cargo.toml [dependencies] tracing: @demo/app#test compiles it without hashing packages/tracing/src/lib.rs",
    ]);
    expect(errors({}, TRACING)).toEqual([]);
  });

  test("fails a crate reached only through another path dependency", () => {
    const changed = { "packages/tracing/Cargo.toml": TRACING_USES_ERRORS };
    expect(errors(changed, TRACING)).toEqual([
      "packages/app/Cargo.toml [dependencies] tracing (through tracing -> errors): @demo/app#test compiles it without hashing packages/errors/Cargo.toml and 1 more of its files",
    ]);
    expect(errors(changed, [...TRACING, ...ERRORS])).toEqual([]);
  });

  test("ignores the dev-dependencies of a dependency, which Cargo does not compile", () => {
    const changed = {
      "packages/tracing/Cargo.toml": TRACING_USES_ERRORS.replace(
        "dependencies",
        "dev-dependencies",
      ),
    };
    expect(errors(changed, TRACING)).toEqual([]);
  });

  test.each([
    ["dev-dependencies", "[dev-dependencies]"],
    ["build-dependencies", "[build-dependencies]"],
    ["target.'cfg(unix)'.dependencies", "[target.'cfg(unix)'.dependencies]"],
    ["workspace.dependencies", "[workspace.dependencies]"],
    ["patch.crates-io", "[patch.crates-io]"],
  ])("fails a missing crate in %s", (table, header) => {
    expect(
      errors(app(`${header}\nerrors = { path = "../errors" }`), []),
    ).toEqual([
      `packages/app/Cargo.toml [${table}] errors: @demo/app#test compiles it without hashing packages/errors/Cargo.toml and 1 more of its files`,
    ]);
  });

  test("follows a path that a dependency inherits from its Cargo workspace", () => {
    const changed = {
      ...app('[dependencies]\ncore = { path = "../tracing/core" }'),
      "packages/tracing/Cargo.toml":
        '[workspace]\nmembers = ["core"]\n[workspace.dependencies]\nerrors = { path = "../errors" }',
      "packages/tracing/core/Cargo.toml":
        "[dependencies]\nerrors.workspace = true",
      "packages/tracing/core/src/lib.rs": "",
    };
    const core = [
      "packages/tracing/core/Cargo.toml",
      "packages/tracing/core/src/lib.rs",
    ];
    // The root manifest counts, but not the sources of the crate beside it.
    expect(errors(changed, [...core, ...ERRORS])).toEqual([
      "packages/app/Cargo.toml [dependencies] core (through core -> its Cargo workspace): @demo/app#test compiles it without hashing packages/tracing/Cargo.toml",
    ]);
    expect(errors(changed, [...core, "packages/tracing/Cargo.toml"])).toEqual([
      expect.stringContaining("core (through core -> errors): @demo/app#test"),
    ]);
  });

  test("requires a new build script, but not the crate's own tests, lockfile or docs", () => {
    const unread = {
      "packages/tracing/tests/http.rs": "",
      "packages/tracing/Cargo.lock": "",
      "packages/tracing/README.md": "",
    };
    expect(errors(unread, TRACING)).toEqual([]);
    expect(
      errors({ ...unread, "packages/tracing/build.rs": "" }, TRACING),
    ).toEqual([expect.stringContaining("packages/tracing/build.rs")]);
  });

  test("leaves a path inside the package to its default inputs", () => {
    const changed = {
      ...app('[dependencies]\ncore = { path = "crates/core" }'),
      "packages/app/crates/core/Cargo.toml": "",
    };
    expect(errors(changed, [])).toEqual([]);
  });

  test("fails when no task is known to compile the crate", () => {
    expect(errors({}, TRACING, [])).toEqual([
      expect.stringContaining("found no cached task of @demo/app"),
    ]);
  });

  test("refuses a path without a crate and an inherited name nothing declares", () => {
    expect(() =>
      errors(app('[dependencies]\ngone = { path = "../gone" }'), []),
    ).toThrow(
      "packages/app/Cargo.toml [dependencies] gone: its path resolves to packages/gone/Cargo.toml",
    );
    expect(() =>
      errors(app("[dependencies]\ngone.workspace = true"), []),
    ).toThrow("packages/app/Cargo.toml inherits gone");
  });
});

/** A `ci-tests.json` whose Cargo step belongs to the tier. */
const ciTests = (tier: "ci" | "extended"): WorkspaceTests => ({
  $schema: "../../scripts/ci-tests.schema.json",
  package: "@demo/app",
  steps: [{ runner: "vitest" }, { runner: "cargo", args: ["--locked"], tier }],
});

describe("tasks that compile Rust", () => {
  const CI = "bun ../../scripts/ci/run-ci-test.ts";

  test.each([
    ["mise exec rust sccache -- cargo test --workspace --locked", true],
    ["cargo fmt --all -- --check && cargo clippy --locked", true],
    ["oxlint-run . && mise exec rust -- cargo fmt --all -- --check", false],
    ["vite build", false],
    ["bun --no-install run native", true],
    ["bun run loop", false],
  ])("%s: %s", (script, expected) => {
    const scripts = new Map([
      ["native", "mise exec -- cargo build"],
      ["loop", "bun run loop"],
    ]);
    expect(compilesRust(script, scripts, undefined)).toBe(expected);
  });

  test("reads the steps of the tier that test:ci runs", () => {
    expect(compilesRust(CI, new Map(), ciTests("ci"))).toBe(true);
    expect(compilesRust(CI, new Map(), ciTests("extended"))).toBe(false);
    expect(
      compilesRust(`${CI} --tier extended`, new Map(), ciTests("extended")),
    ).toBe(true);
  });
});
