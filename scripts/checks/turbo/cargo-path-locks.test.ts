import path from "node:path";
import { describe, expect, test } from "vitest";
import { createGitFixture, hermeticGitEnv } from "../../lib/test-git.ts";

import { parseManifest } from "./cargo-path-inputs.ts";
import { cargoPathLockErrors } from "./cargo-path-locks.ts";

const APP = "packages/app/Cargo.toml";
const PROVIDER = "packages/errors/Cargo.toml";
const LOCK = "packages/app/Cargo.lock";
const CONSUMER = `[package]
name = "app"
version = "1.0.0"

[dependencies]
regex = "1"
errors = { path = "../errors", features = ["sdk"] }`;
const ERRORS = `[package]
name = "errors"
version = "0.1.0"

[features]
sdk = ["dep:regex"]

[dependencies]
regex = { version = "1", optional = true }

[dev-dependencies]
test-only = "1"`;

// The application also uses regex directly. Its presence anywhere else in
// the lock does not satisfy the sdk feature's new dependency on regex.
const STALE = `version = 4

[[package]]
name = "app"
version = "1.0.0"
dependencies = ["errors", "regex"]

[[package]]
name = "regex"
version = "1.12.0"
source = "registry+test"

[[package]]
name = "errors"
version = "0.1.0"`;
const MISSING =
  "packages/app/Cargo.lock: app uses errors, whose locked dependencies are missing regex.";
const MANIFESTS = { [APP]: CONSUMER, [PROVIDER]: ERRORS };
const LOCKS = { [LOCK]: STALE };

function check(
  manifests: Readonly<Record<string, string>> = MANIFESTS,
  locks: Readonly<Record<string, string>> = LOCKS,
): string[] {
  return cargoPathLockErrors(
    new Map(
      Object.entries(manifests).map(([file, text]) => [
        file,
        parseManifest(file, text),
      ]),
    ),
    new Map(Object.entries(locks)),
  );
}

describe("Cargo path dependency locks", () => {
  test("the gate reads the integrated checkout and ignores untracked and sandbox projects", async () => {
    const fixture = await createGitFixture({
      ...MANIFESTS,
      ...LOCKS,
      "sandbox/example/Cargo.lock": "invalid TOML",
    });
    try {
      await fixture.put("untracked/Cargo.toml", "invalid TOML");
      const runGate = () =>
        Bun.spawnSync(
          [
            process.execPath,
            path.join(import.meta.dir, "check-cargo-path-locks.ts"),
          ],
          {
            cwd: fixture.root,
            env: hermeticGitEnv(fixture.root),
            windowsHide: true,
          },
        );
      const stale = runGate();
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr.toString()).toContain(MISSING);
      await fixture.put(LOCK, STALE + '\ndependencies = ["regex"]');
      const repaired = runGate();
      expect(repaired.exitCode).toBe(0);
      expect(repaired.stdout.toString()).toContain(
        "OK (2 manifests, 1 lockfiles)",
      );
    } finally {
      await fixture.remove();
    }
  });

  test("checks the provider's own edge in the consumer lock", () => {
    expect(check()).toEqual([MISSING]);
    expect(
      check(undefined, { [LOCK]: STALE.replace("version = 4", "version = 3") }),
    ).toEqual([MISSING]);
    expect(
      check(undefined, {
        [LOCK]: STALE + '\ndependencies = ["regex 1.12.0 (registry+test)"]',
      }),
    ).toEqual([]);
    expect(check(undefined, { "packages/errors/Cargo.lock": STALE })).toEqual(
      [],
    );
  });

  test("checks required string and table dependencies even with no features", () => {
    const consumer = CONSUMER.replace(', features = ["sdk"]', "");
    for (const dep of ['"1"', '{ version = "1" }']) {
      const provider = ERRORS.replace(
        'sdk = ["dep:regex"]',
        "sdk = []",
      ).replace('{ version = "1", optional = true }', dep);
      expect(check({ [APP]: consumer, [PROVIDER]: provider })).toEqual([
        MISSING,
      ]);
    }
  });

  test("uses package names for renamed path and activated dependencies", () => {
    const consumer = CONSUMER.replace(
      "errors = {",
      'report = { package = "errors",',
    );
    const provider = ERRORS.replace("dep:regex", "dep:pattern").replace(
      "regex = {",
      'pattern = { package = "regex",',
    );
    const manifests = { [APP]: consumer, [PROVIDER]: provider };
    expect(check(manifests)).toEqual([MISSING]);
    expect(
      check(manifests, { [LOCK]: STALE + '\ndependencies = ["regex"]' }),
    ).toEqual([]);
  });

  test("reads an explicit member's inherited version and the root lock", () => {
    const member = CONSUMER.replace(
      'version = "1.0.0"',
      "version.workspace = true",
    ).replace("../errors", "../../../errors");
    const root =
      '[workspace]\nmembers = ["crates/app"]\n[workspace.package]\nversion = "1.0.0"';
    const manifests = {
      [APP]: root,
      "packages/app/crates/app/Cargo.toml": member,
      [PROVIDER]: ERRORS,
    };
    expect(check(manifests)).toEqual([MISSING]);
    expect(
      check(manifests, { "packages/app/crates/app/Cargo.lock": STALE }),
    ).toEqual([]);
    expect(
      check({ ...manifests, [APP]: root.replace("crates/app", "another") }),
    ).toEqual([]);
  });

  test.each([
    CONSUMER.replace(', features = ["sdk"]', ""),
    CONSUMER.replace("[dependencies]", "[dev-dependencies]").replace(
      ', features = ["sdk"]',
      "",
    ),
    CONSUMER.replace("features =", "optional = true, features ="),
    CONSUMER.replace("[dependencies]", "[target.'cfg(unix)'.dependencies]"),
    CONSUMER.replace("errors = {", "other = {"),
  ])("does not infer an active edge from an unproven link (%#)", (consumer) => {
    expect(check({ [APP]: consumer, [PROVIDER]: ERRORS })).toEqual([]);
  });

  test("ignores provider dev-dependencies and feature names without a direct dep: link", () => {
    expect(
      check({
        [APP]: CONSUMER,
        [PROVIDER]: ERRORS.replace(
          'sdk = ["dep:regex"]',
          'sdk = ["other"]\nother = ["dep:regex"]',
        ),
      }),
    ).toEqual([]);
  });

  test.each([
    STALE.replace('"errors", ', ""),
    STALE.replace('"errors", ', '"errors 0.2.0", '),
    STALE.replace('version = "0.1.0"', 'version = "0.2.0"'),
    STALE.replace('version = "1.0.0"', 'version = "1.1.0"'),
    STALE + '\nsource = "registry+test"',
    STALE + '\n[[package]]\nname = "errors"\nversion = "0.2.0"',
  ])(
    "requires unique reachable local packages of the right versions (%#)",
    (lock) => {
      expect(check(undefined, { [LOCK]: lock })).toEqual([]);
    },
  );

  test("does not infer a local path when a second crate has the same name", () => {
    expect(
      check({
        [APP]: CONSUMER,
        [PROVIDER]: ERRORS,
        "other/Cargo.toml": ERRORS,
      }),
    ).toEqual([]);
  });

  test.each(["[[package", "version = 4\npackage = false"])(
    "reports malformed lock input with the file name (%#)",
    (lock) => {
      expect(() => check(undefined, { [LOCK]: lock })).toThrow(
        `${LOCK}: invalid Cargo lockfile`,
      );
    },
  );
});
