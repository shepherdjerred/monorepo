import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { isSwiftFormatCandidate } from "../../lib/tracked-files.ts";
import { checkSwiftFormat, swiftFormatter } from "./swift-format.ts";

/** Fails on any file whose second line is not indented by four spaces. */
const FAKE_FORMATTER = `#!/usr/bin/env bash
case "$1" in
  --version) echo "$FAKE_VERSION"; exit 0 ;;
  dump-configuration) echo '{"lineLength":100,"rules":{"OrderedImports":true}}'; exit 0 ;;
esac
status=0
for file in "$@"; do
  case "$file" in
    *.swift) grep -q '^    print' "$file" || { echo "$file:2:1: error: [Indentation]" >&2; status=1; } ;;
  esac
done
exit "$status"
`;

let repository: string;
const root = process.cwd();
beforeEach(async () => {
  repository = await mkdtemp(path.join(tmpdir(), "swift-format-"));
  await write("bin/swift-format", FAKE_FORMATTER);
  await chmod(path.join(repository, "bin/swift-format"), 0o755);
  await write(
    ".swift-format",
    '{"lineLength":80,"rules":{"OrderedImports":false}}',
  );
  await write(
    "ci/scripts/swiftlint/pins.json",
    '{"builderImage":"docker.io/library/swift:6.4.3-jammy@sha256:0"}',
  );
  await write("packages/a/Good.swift", "func a() {\n    print(1)\n}\n");
  await write("sandbox/Bad.swift", "func a() {\n  print(1)\n}\n");
  process.chdir(repository);
  Bun.spawnSync(["git", "init", "--quiet"], { windowsHide: true });
});
afterEach(async () => {
  process.chdir(root);
  await rm(repository, { recursive: true });
});

async function write(file: string, content: string): Promise<void> {
  await Bun.write(path.join(repository, file), content);
}

async function check(options: { version?: string; exact?: boolean } = {}) {
  Bun.spawnSync(["git", "add", "--all"], { windowsHide: true });
  await checkSwiftFormat({
    formatter: {
      command: [path.join(repository, "bin/swift-format")],
      env: { FAKE_VERSION: options.version ?? "6.4.3" },
      exact: options.exact ?? true,
    },
  });
}

describe("checkSwiftFormat", () => {
  test("passes formatted files and leaves sandbox out", async () => {
    await expect(check()).resolves.toBeUndefined();
  });

  test("fails on one unformatted file", async () => {
    await write("scripts/Bad.swift", "func a() {\n  print(1)\n}\n");
    await expect(check()).rejects.toThrow("bun run swift-format --fix");
  });

  test("fails where the version must be CI's and is not", async () => {
    await expect(check({ version: "6.4.4" })).rejects.toThrow(
      "running 6.4.4; CI decides with 6.4.3",
    );
    await expect(
      check({ version: "6.4.4", exact: false }),
    ).resolves.toBeUndefined();
  });

  test("fails when the configuration leaves a setting or rule unnamed", async () => {
    await write(".swift-format", '{"rules":{}}');
    await expect(check()).rejects.toThrow(
      "must name lineLength, OrderedImports",
    );
  });

  test("fails on a second configuration or an ignore file", async () => {
    await write(".swift-format-ignore", "*");
    await write("packages/a/.swift-format", "{}");
    await write("sandbox/a/.swift-format", "{}");
    await expect(check()).rejects.toThrow(
      /delete \.swift-format-ignore, packages\/a\/\.swift-format$/u,
    );
  });

  test("fails when the builder image names no Swift version", async () => {
    await write(
      "ci/scripts/swiftlint/pins.json",
      '{"builderImage":"debian:12"}',
    );
    await expect(check()).rejects.toThrow("no Swift version in debian:12");
  });

  test("fails when discovery finds no Swift files", async () => {
    await rm(path.join(repository, "packages/a/Good.swift"));
    await expect(check()).rejects.toThrow("discovery is broken");
  });
});

test("selects every Swift file outside sandbox", () => {
  expect(isSwiftFormatCandidate("scripts/onepassword/a.swift")).toBe(true);
  expect(isSwiftFormatCandidate("sandbox/archive/a.swift")).toBe(false);
  expect(isSwiftFormatCandidate("packages/a/Package.resolved")).toBe(false);
});

test("only a Mac may run a version other than CI's", () => {
  expect(swiftFormatter("linux")).toEqual({
    command: ["swift-format"],
    env: {},
    exact: true,
  });
  expect(swiftFormatter("darwin").exact).toBe(false);
});
