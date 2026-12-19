import { expect, test } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyProjectVersionUpdates,
  atomicSwapDirectory,
  finalizeStagedRelease,
  parseReleaseArgs,
} from "./release-version.ts";

const sampleProjectYml = `settings:
  base:
    MARKETING_VERSION: "0.1.0"
    CURRENT_PROJECT_VERSION: "7"
`;

test("parses dry-run, version, build, and bump-build flags", () => {
  expect(
    parseReleaseArgs(["--dry-run", "--version", "1.2.3", "--bump-build"]),
  ).toEqual({
    dryRun: true,
    version: "1.2.3",
    bumpBuild: true,
  });
  expect(parseReleaseArgs(["--build", "12"])).toEqual({
    dryRun: false,
    build: "12",
    bumpBuild: false,
  });
  expect(() => parseReleaseArgs(["--build", "12", "--bump-build"])).toThrow();
  expect(() => parseReleaseArgs(["--version", "not-semver"])).toThrow();
  expect(() => parseReleaseArgs(["--build", "0"])).toThrow();
  expect(() => parseReleaseArgs(["--unknown"])).toThrow();
});

test("updates MARKETING_VERSION and bumps CURRENT_PROJECT_VERSION in project.yml", () => {
  const bumped = applyProjectVersionUpdates(sampleProjectYml, {
    version: "0.2.0",
    bumpBuild: true,
  });
  expect(bumped.changed).toBe(true);
  expect(bumped.nextVersion).toBe("0.2.0");
  expect(bumped.nextBuild).toBe("8");
  expect(bumped.updatedText).toContain('MARKETING_VERSION: "0.2.0"');
  expect(bumped.updatedText).toContain('CURRENT_PROJECT_VERSION: "8"');

  const unchanged = applyProjectVersionUpdates(sampleProjectYml, {});
  expect(unchanged.changed).toBe(false);
  expect(unchanged.updatedText).toBe(sampleProjectYml);
});

test("atomicSwapDirectory promotes staging into target and removes old backup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "release-swap-"));
  const staging = path.join(root, "staging");
  const target = path.join(root, "release");
  try {
    await mkdir(staging, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "marker.txt"), "old");
    await writeFile(path.join(staging, "marker.txt"), "new");

    await atomicSwapDirectory(staging, target);
    expect(await readFile(path.join(target, "marker.txt"), "utf8")).toBe("new");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("atomicSwapDirectory rolls back previous target when promotion rename fails", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "release-rollback-"));
  const staging = path.join(root, "staging");
  const target = path.join(root, "release");
  try {
    await mkdir(staging, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "marker.txt"), "preserved");
    await writeFile(path.join(staging, "marker.txt"), "broken");

    let calls = 0;
    await expect(
      atomicSwapDirectory(staging, target, {
        async renameImpl(from, to) {
          calls += 1;
          if (calls === 2) {
            throw new Error("simulated rename failure");
          }
          await rename(from, to);
        },
      }),
    ).rejects.toThrow("simulated rename failure");

    expect(await readFile(path.join(target, "marker.txt"), "utf8")).toBe(
      "preserved",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("finalizeStagedRelease keeps existing release directory intact during dry-run", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "release-dryrun-"));
  const staging = path.join(root, "release-staging-abc");
  const releaseDir = path.join(root, "release");
  try {
    await mkdir(staging, { recursive: true });
    await mkdir(releaseDir, { recursive: true });
    await writeFile(
      path.join(releaseDir, "TaskNotes-1.0.0.zip"),
      "notarized-distributable",
    );
    await writeFile(
      path.join(staging, "TaskNotes.xcarchive"),
      "unexported-dry-run",
    );

    const result = await finalizeStagedRelease(staging, releaseDir, {
      dryRun: true,
    });
    expect(result.promotedToRelease).toBe(false);
    expect(result.outputDir).toBe(path.join(root, "release-dry-run"));
    // Existing notarized release directory must remain untouched.
    expect(
      await readFile(path.join(releaseDir, "TaskNotes-1.0.0.zip"), "utf8"),
    ).toBe("notarized-distributable");
    // Dry-run staging is moved into the separate dry-run output directory.
    expect(
      await readFile(
        path.join(result.outputDir, "TaskNotes.xcarchive"),
        "utf8",
      ),
    ).toBe("unexported-dry-run");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
