import { afterEach, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  assertS3ObjectsMatchSource,
  assertStaticSiteComplete,
  forceMutableUploadCommand,
  isMissingS3Object,
  mutableSitePruneCommand,
  s3StaticSiteDownloadCommand,
  staticSiteFilePaths,
  staticSiteSyncDryRunCommand,
} from "./s3-static-site.ts";
import { filesHaveSameBytes } from "./s3-static-site-readback.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("forced mutable upload overwrites entrypoints and preserves protected prefixes", () => {
  expect(
    forceMutableUploadCommand({
      source: "/tmp/release",
      dest: "s3://scout-frontend/",
      endpoint: "https://s3.example.test",
      excludes: ["_astro/*", "app/assets/*", ".release-version"],
      dryRun: false,
    }),
  ).toEqual([
    "aws",
    "s3",
    "cp",
    "/tmp/release",
    "s3://scout-frontend/",
    "--recursive",
    "--endpoint-url",
    "https://s3.example.test",
    "--exclude",
    "_astro/*",
    "--exclude",
    "app/assets/*",
    "--exclude",
    ".release-version",
    "--cache-control",
    "no-cache",
  ]);
});

test("forced mutable upload supports an AWS dry run", () => {
  expect(
    forceMutableUploadCommand({
      source: "/tmp/release",
      dest: "s3://scout-frontend/",
      endpoint: "https://s3.example.test",
      excludes: [],
      dryRun: true,
    }).at(-1),
  ).toBe("--dryrun");
});

test("mutable pruning protects immutable files and the release marker", () => {
  expect(
    mutableSitePruneCommand({
      source: "/tmp/release",
      dest: "s3://scout-frontend/",
      endpoint: "https://s3.example.test",
      excludes: ["_astro/*", "app/assets/*", ".release-version"],
    }),
  ).toEqual([
    "aws",
    "s3",
    "sync",
    "/tmp/release",
    "s3://scout-frontend/",
    "--endpoint-url",
    "https://s3.example.test",
    "--exclude",
    "_astro/*",
    "--exclude",
    "app/assets/*",
    "--exclude",
    ".release-version",
    "--cache-control",
    "no-cache",
    "--delete",
  ]);
});

test("static-site reconciliation probes every release file without pruning retained assets", () => {
  expect(
    staticSiteSyncDryRunCommand({
      source: "/tmp/release",
      bucket: "scout-frontend-beta",
      endpoint: "https://s3.example.test",
    }),
  ).toEqual([
    "aws",
    "s3",
    "sync",
    "/tmp/release",
    "s3://scout-frontend-beta/",
    "--endpoint-url",
    "https://s3.example.test",
    "--dryrun",
  ]);
});

test("release certification enumerates every file for byte-for-byte readback", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "static-site-files-"));
  temporaryDirectories.push(directory);
  await Bun.write(`${directory}/index.html`, "home");
  await mkdir(`${directory}/docs/reference`, { recursive: true });
  await mkdir(`${directory}/_astro`, { recursive: true });
  await Bun.write(`${directory}/docs/reference/index.html`, "reference");
  await Bun.write(`${directory}/_astro/site.js`, "asset");

  await expect(staticSiteFilePaths(directory)).resolves.toEqual([
    "_astro/site.js",
    "docs/reference/index.html",
    "index.html",
  ]);
});

test("release certification rejects equal-length binary mutations", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "static-site-bytes-"));
  temporaryDirectories.push(directory);
  const expected = `${directory}/expected.webp`;
  const mutated = `${directory}/mutated.webp`;
  await Bun.write(expected, new Uint8Array([0, 1, 2, 3]));
  await Bun.write(mutated, new Uint8Array([0, 1, 9, 3]));

  await expect(filesHaveSameBytes(expected, mutated)).resolves.toBe(false);
});

test("release certification downloads selected stage objects once before local comparison", () => {
  expect(
    s3StaticSiteDownloadCommand({
      bucket: "scout-frontend-beta",
      destination: "/tmp/release-readback",
      endpoint: "https://s3.example.test",
      paths: ["index.html", "docs/reference/scoutql-filters/index.html"],
    }),
  ).toEqual([
    "aws",
    "s3",
    "sync",
    "s3://scout-frontend-beta/",
    "/tmp/release-readback",
    "--endpoint-url",
    "https://s3.example.test",
    "--exclude",
    "*",
    "--include",
    "index.html",
    "--include",
    "docs/reference/scoutql-filters/index.html",
  ]);
});

test("recognizes only missing-object S3 diagnostics as repairable drift", () => {
  expect(
    isMissingS3Object(
      'fatal error: An error occurred (404) when calling the HeadObject operation: Key "app/index.html" does not exist',
    ),
  ).toBe(true);
  expect(
    isMissingS3Object(
      "fatal error: An error occurred (NoSuchKey) when calling the GetObject operation",
    ),
  ).toBe(true);
  expect(
    isMissingS3Object(
      "download failed: s3://bucket/key to - An error occurred (404) when calling the HeadObject operation: Not Found",
    ),
  ).toBe(true);
  expect(isMissingS3Object("fatal error: Access Denied")).toBe(false);
  expect(isMissingS3Object("fatal error: 404 upstream gateway")).toBe(false);
});

test("a release missing an entrypoint is refused before it is synced", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "static-site-entry-"));
  temporaryDirectories.push(directory);
  await Bun.write(`${directory}/index.html`, "home");

  await expect(
    assertStaticSiteComplete(directory, "site", ["index.html"]),
  ).resolves.toBeUndefined();
  await expect(assertStaticSiteComplete(directory, "site")).rejects.toThrow(
    "app/index.html is missing",
  );
});

test.each([
  { served: { "index.html": "home", "app.js": "new" }, differs: undefined },
  { served: { "index.html": "home", "app.js": "old" }, differs: "app.js" },
  { served: { "app.js": "new" }, differs: "index.html" },
])(
  "release certification names the first served file that differs ($differs)",
  async ({ served, differs }) => {
    const directory = await mkdtemp(path.join(tmpdir(), "static-site-served-"));
    temporaryDirectories.push(directory);
    await Bun.write(`${directory}/source/index.html`, "home");
    await Bun.write(`${directory}/source/app.js`, "new");
    for (const [file, text] of Object.entries(served))
      await Bun.write(`${directory}/bucket/${file}`, text);
    // A stand-in `aws s3 sync <bucket> <destination>` on PATH.
    await Bun.write(`${directory}/aws`, '#!/bin/sh\ncp -R "$BUCKET" "$4"\n');
    await chmod(`${directory}/aws`, 0o755);

    const certified = assertS3ObjectsMatchSource({
      sourceDir: `${directory}/source`,
      bucket: "site",
      paths: ["index.html", "app.js"],
      scratchDir: directory,
      endpoint: "https://s3.example.test",
      env: {
        PATH: `${directory}:/usr/bin:/bin`,
        BUCKET: `${directory}/bucket`,
      },
    });
    await (differs === undefined
      ? expect(certified).resolves.toBeUndefined()
      : expect(certified).rejects.toThrow(`s3://site/${differs} differs`));
  },
);
