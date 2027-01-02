import { afterEach, describe, expect, test, vi } from "vitest";

import {
  ageViolations,
  parseExtraPins,
  parsePins,
  parseRecords,
  startingListGrowth,
  type PinRecord,
} from "./judge.ts";
import { catalogRenovateViolations } from "./renovate-policy.ts";
import { lookupPinRelease, releaseFrom, updateRecords } from "./update.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const TARGETED = { kind: "targeted" } as const;

function pin(overrides: Partial<PinRecord> = {}): PinRecord {
  return {
    version: "2.0.0",
    released: "2026-11-01T00:00:00.000Z",
    adopted: "2026-12-01T00:00:00.000Z",
    source: "https://example.test/releases/2.0.0",
    ...overrides,
  };
}

const young = { adopted: "2026-11-30T23:59:59.000Z" };

function onStartingList(oldEnoughOn: string): PinRecord {
  return pin({ ...young, exception: { kind: "starting-list", oldEnoughOn } });
}

function fileWithException(kind: string): string {
  return JSON.stringify({ tools: { jq: { ...pin(), exception: { kind } } } });
}

const noLookup = () => Promise.reject(new Error("unexpected lookup"));

function violations(record: PinRecord): string[] {
  return ageViolations({ jq: "2.0.0" }, { jq: record }, NOW);
}

describe("ageViolations", () => {
  test("accepts a release adopted exactly 30 full days after publication", () => {
    expect(violations(pin())).toEqual([]);
  });

  test("rejects a release adopted one second early", () => {
    expect(violations(pin(young))).toEqual([
      expect.stringMatching(
        /^jq@2\.0\.0: .*under 30 days later\. Wait until 2026-12-01T00:00:00\.000Z/u,
      ),
    ]);
  });

  test("keeps rejecting an early adoption after the release has matured", () => {
    const later = new Date("2030-01-01T00:00:00.000Z");
    expect(ageViolations({ jq: "2.0.0" }, { jq: pin(young) }, later)).toEqual([
      expect.stringContaining("under 30 days later"),
    ]);
  });

  test("rejects a pin whose release date is not recorded", () => {
    const unknown = expect.stringContaining("release date unknown");
    expect(ageViolations({ jq: "2.0.0" }, {}, NOW)).toEqual([unknown]);
    expect(ageViolations({ jq: "2.0.1" }, { jq: pin() }, NOW)).toEqual([
      unknown,
    ]);
  });

  test("accepts a targeted update of any age", () => {
    expect(violations(pin({ ...young, exception: TARGETED }))).toEqual([]);
  });

  test("rejects an exception that is no longer needed", () => {
    expect(violations(pin({ exception: TARGETED }))).toEqual([
      expect.stringContaining("remove its exception"),
    ]);
  });

  test("checks the date a starting-list entry turns 30 days old", () => {
    expect(violations(onStartingList("2026-12-01"))).toEqual([]);
    expect(violations(onStartingList("2026-12-02"))).toEqual([
      expect.stringContaining("must be 2026-12-01"),
    ]);
  });

  test("rejects an adoption date in the future", () => {
    expect(violations(pin({ adopted: "2026-12-25T00:00:00.000Z" }))).toEqual([
      "jq@2.0.0: its adoption date is in the future",
    ]);
  });

  test("rejects a record for a tool nothing pins", () => {
    expect(ageViolations({}, { jq: pin() }, NOW)).toEqual([
      expect.stringContaining("no longer pinned"),
    ]);
  });
});

test("the starting list only shrinks", () => {
  const listed = onStartingList("2026-12-01");
  expect(startingListGrowth({ jq: listed }, undefined)).toEqual([]);
  expect(startingListGrowth({ jq: listed }, { jq: listed })).toEqual([]);
  expect(startingListGrowth({ jq: pin() }, { jq: listed })).toEqual([]);
  expect(startingListGrowth({ jq: listed }, { jq: pin() })).toEqual([
    expect.stringContaining("can only shrink"),
  ]);
  expect(
    startingListGrowth({ jq: { ...listed, version: "2.0.1" } }, { jq: listed }),
  ).toHaveLength(1);
});

describe("parsing", () => {
  test("reads plain and table pins", () => {
    expect(
      parsePins({
        tools: { jq: "1.8.2", gen: { version: "2.1.0", os: ["macos"] } },
      }),
    ).toEqual({ jq: "1.8.2", gen: "2.1.0" });
  });

  test("rejects an exception of an unknown kind", () => {
    expect(parseRecords(fileWithException("targeted"))).toHaveProperty("jq");
    expect(() => parseRecords(fileWithException("sweep"))).toThrow();
  });
});

describe("releaseFrom", () => {
  const output = JSON.stringify([
    {
      version: "1.0.0",
      created_at: "2026-10-01T00:00:00Z",
      release_url: "https://example.test/1.0.0",
    },
    { version: "2.0.0", created_at: "2026-11-18T03:20:06.930042" },
    { version: "3.0.0" },
  ]);

  test("reads the date and where it came from", () => {
    expect(releaseFrom(output, "jq", "1.0.0")).toEqual({
      released: "2026-10-01T00:00:00.000Z",
      source: "https://example.test/1.0.0",
    });
  });

  test("reads a time without a zone as UTC", () => {
    expect(releaseFrom(output, "jq", "2.0.0")).toEqual({
      released: "2026-11-18T03:20:06.930Z",
      source: "mise ls-remote jq --json",
    });
  });

  test("reports no date for an undated or unlisted version", () => {
    expect(releaseFrom(output, "jq", "3.0.0")).toBeUndefined();
    expect(releaseFrom(output, "jq", "4.0.0")).toBeUndefined();
  });
});

describe("updateRecords", () => {
  const released = {
    released: "2026-12-20T00:00:00.000Z",
    source: "https://example.test/releases/2.0.1",
  };

  test("looks up only changed pins and drops their old exception", async () => {
    const kept = pin();
    const result = await updateRecords(
      { jq: "2.0.1", yq: "2.0.0" },
      {
        jq: pin({ ...young, exception: TARGETED }),
        yq: kept,
        gone: pin(),
      },
      { now: NOW },
      (tool) => (tool === "jq" ? Promise.resolve(released) : noLookup()),
    );
    expect(result).toEqual({
      records: {
        jq: { version: "2.0.1", adopted: NOW.toISOString(), ...released },
        yq: kept,
      },
      unknown: [],
    });
  });

  test("marks only the named tool as targeted, and only while it is young", async () => {
    const pins = { jq: "2.0.1", yq: "2.0.1" };
    const update = (now: Date) =>
      updateRecords(pins, {}, { now, targeted: new Set(["jq"]) }, () =>
        Promise.resolve(released),
      );
    const { records } = await update(NOW);
    expect(records["jq"]?.exception).toEqual(TARGETED);
    expect(records["yq"]?.exception).toBeUndefined();
    expect(ageViolations(pins, records, NOW)).toEqual([
      expect.stringMatching(/^yq@2\.0\.1: .*--targeted <tool>/u),
    ]);
    const old = await update(new Date("2027-02-01T00:00:00.000Z"));
    expect(old.records["jq"]?.exception).toBeUndefined();
  });

  test("marks an already recorded young pin as targeted", async () => {
    const pins = { jq: "2.0.0" };
    const early = new Date("2026-11-30T23:59:59.500Z");
    const { records } = await updateRecords(
      pins,
      { jq: pin(young) },
      { now: early, targeted: new Set(["jq"]) },
      noLookup,
    );
    expect(ageViolations(pins, records, early)).toEqual([]);
  });

  test("rejects a targeted tool that nothing pins", async () => {
    await expect(
      updateRecords({}, {}, { now: NOW, targeted: new Set(["jqq"]) }, noLookup),
    ).rejects.toThrow("not pinned, so not updated: jqq");
  });

  test("leaves a pin with no published date unrecorded", async () => {
    const pins = { jq: "2.0.1" };
    const result = await updateRecords(pins, { jq: pin() }, { now: NOW }, () =>
      Promise.resolve(undefined),
    );
    expect(result).toEqual({ records: {}, unknown: ["jq@2.0.1"] });
    expect(ageViolations(pins, result.records, NOW)).toHaveLength(1);
  });

  test("accepts a young release again once it has turned 30 days old", async () => {
    const listed = pin({ ...young, exception: TARGETED });
    const pins = { jq: "2.0.0" };
    const early = new Date("2026-11-30T23:59:59.500Z");
    const before = await updateRecords(
      pins,
      { jq: listed },
      { now: early },
      noLookup,
    );
    expect(before.records).toEqual({ jq: listed });
    const after = await updateRecords(
      pins,
      { jq: listed },
      { now: NOW },
      noLookup,
    );
    expect(after.records).toEqual({ jq: pin({ adopted: NOW.toISOString() }) });
  });
});

const EXTRA_SOURCES = {
  packageJson: JSON.stringify({
    devDependencies: { knip: "6.55.0", lefthook: "^2.2.4" },
  }),
  dotfilesMise: {
    tools: { bun: "1.5.0", maven: "3.9.14", node: "lts", python: "latest" },
  },
  dotfilesWindowsMise: {
    tools: { jq: "1.8.2", uv: "latest", "pypi:jc": "1.26.2" },
  },
  dotnetToolsJson: JSON.stringify({
    tools: { csharpier: { version: "1.4.1" } },
  }),
  gradleCatalog: {
    versions: {
      errorprone: "2.53.0",
      nullaway: "0.14.4",
      "errorprone-support": "0.31.0",
      "google-java-format": "2.0.0",
      ktfmt: "0.65",
      pmd: "7.30.0",
    },
    plugins: {
      errorprone: { id: "net.ltgt.errorprone", version: "5.2.0" },
      spotless: { id: "com.diffplug.spotless", version: "8.12.0" },
      "fabric-loom": {
        id: "net.fabricmc.fabric-loom",
        version: { ref: "fabric-loom" },
      },
    },
  },
  stormForumDockerfile:
    "FROM php:8.6.1-fpm-bookworm@sha256:fe7829b20fac2aa8cf4465eb1f8405f786ed6d597fba7e53040c0c74de3225fd AS runtime\n",
  ciImageDockerfile:
    "ARG PWSH_VERSION=7.7.0\nARG PSSCRIPTANALYZER_VERSION=1.25.0\n",
  miseLock: {
    tools: {
      python: [
        {
          version: "3.15.2",
          "platforms.linux-arm64": {
            url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261201/cpython-3.15.2+20261201.tar.gz",
          },
        },
      ],
    },
  },
  versionCatalogJson: JSON.stringify({
    entries: [
      {
        name: "argo-cd",
        artifactType: "helm-chart",
        management: {
          managed: true,
          datasource: "helm",
          versioning: "semver",
        },
        value: "10.20.14",
      },
      {
        name: "bluemap/archive-cli",
        artifactType: "package",
        management: { managed: false },
        value: "5.28",
      },
    ],
  }),
};

describe("parseExtraPins", () => {
  test("extracts non-mise pins, skips floating mise refs and managed catalog entries", () => {
    const pins = parseExtraPins(EXTRA_SOURCES);
    expect(pins).toEqual({
      "npm:knip": "6.55.0",
      "npm:lefthook": "2.2.4",
      "dotfiles-mise:bun": "1.5.0",
      "dotfiles-mise:maven": "3.9.14",
      "dotfiles-windows-mise:jq": "1.8.2",
      "dotfiles-windows-mise:pypi:jc": "1.26.2",
      "mise-lock:python": "3.15.2+20261201",
      "dotnet-tool:csharpier": "1.4.1",
      "gradle-linter:errorprone": "2.53.0",
      "gradle-linter:nullaway": "0.14.4",
      "gradle-linter:errorprone-support": "0.31.0",
      "gradle-linter:google-java-format": "2.0.0",
      "gradle-linter:ktfmt": "0.65",
      "gradle-linter:pmd": "7.30.0",
      "gradle-linter:plugin-errorprone": "5.2.0",
      "gradle-linter:plugin-spotless": "8.12.0",
      "docker:storm-forum/php":
        "8.6.1-fpm-bookworm@sha256:fe7829b20fac2aa8cf4465eb1f8405f786ed6d597fba7e53040c0c74de3225fd",
      "ci-image:pwsh": "7.7.0",
      "ci-image:psscriptanalyzer": "1.25.0",
      "catalog:bluemap/archive-cli": "5.28",
    });
  });

  test("rejects a newly added young or unrecorded pin outside .mise.toml", () => {
    const pins = parseExtraPins({
      ...EXTRA_SOURCES,
      packageJson: JSON.stringify({
        devDependencies: { knip: "6.55.0", lefthook: "^2.2.4", fresh: "1.0.0" },
      }),
      miseLock: {
        tools: {
          python: [
            {
              version: "3.15.2",
              "platforms.linux-arm64": {
                url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261220/cpython-3.15.2+20261220.tar.gz",
              },
            },
          ],
        },
      },
    });
    const records = Object.fromEntries(
      Object.entries(parseExtraPins(EXTRA_SOURCES)).map(([tool, version]) => [
        tool,
        pin({ version }),
      ]),
    );
    records["npm:fresh"] = pin({
      version: "1.0.0",
      released: "2026-12-20T00:00:00.000Z",
      adopted: "2026-12-24T00:00:00.000Z",
    });
    const found = ageViolations(pins, records, NOW);
    expect(found).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^npm:fresh@1\.0\.0: .*under 30 days later/u),
        expect.stringMatching(
          /^mise-lock:python@3\.15\.2\+20261220: release date unknown/u,
        ),
      ]),
    );
  });
});

describe("catalogRenovateViolations", () => {
  const catalogJson = JSON.stringify({
    entries: [
      {
        name: "stashapp/stash",
        artifactType: "image",
        management: {
          managed: true,
          datasource: "docker",
          registryUrl: "https://docker.io",
          versioning: "semver",
        },
        value:
          "v0.32.0@sha256:1099ffd7cc53f165916a07644874448011308a46eadbcd4edd328786e59b5eb9",
      },
    ],
  });
  const catalogPattern = String.raw`"name":\s*"(?<depName>[^"]+)",[\s\S]{0,240}?"management":\s*\{\s*"managed":\s*true,\s*"datasource":\s*"(?<datasource>[^"]+)"(?:,\s*"registryUrl":\s*"(?<registryUrl>[^"]+)")?,\s*"versioning":\s*"(?<versioning>[^"]+)"(?:,\s*"packageName":\s*"(?<packageName>[^"]+)")?\s*\},\s*"value":\s*"(?<currentValue>[^"@]+)(?:@(?<currentDigest>sha256:[a-f0-9]{64}))?"`;
  const validRenovate = {
    minimumReleaseAge: "30 days",
    minimumReleaseAgeBehaviour: "timestamp-required",
    customManagers: [
      {
        managerFilePatterns: ["packages/version-catalog/src/catalog.json"],
        matchStrings: [catalogPattern],
      },
    ],
    packageRules: [],
  };

  test("passes when Renovate enforces 30-day timestamp-required across all managed entries", () => {
    expect(
      catalogRenovateViolations(catalogJson, JSON.stringify(validRenovate)),
    ).toEqual([]);
  });

  test("rejects weakened Renovate 30-day settings, overrides, unmatched managed entries, and undigested images", () => {
    const brokenCatalog = JSON.stringify({
      entries: [
        {
          name: "example/app",
          artifactType: "image",
          management: { managed: true, datasource: "docker" },
          value: "1.0.0",
        },
      ],
    });
    const brokenRenovate = JSON.stringify({
      ...validRenovate,
      minimumReleaseAge: "7 days",
      minimumReleaseAgeBehaviour: "timestamp-optional",
      packageRules: [{ description: "bypass", minimumReleaseAge: "0 days" }],
    });
    const found = catalogRenovateViolations(brokenCatalog, brokenRenovate);
    expect(found).toEqual([
      expect.stringContaining('minimumReleaseAge must be "30 days"'),
      expect.stringContaining(
        'minimumReleaseAgeBehaviour must be "timestamp-required"',
      ),
      expect.stringContaining("packageRule (bypass)"),
      expect.stringContaining("must be pinned with an @sha256 digest"),
      expect.stringContaining("not matched by renovate.json"),
    ]);
  });
});

describe("lookupPinRelease", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("queries GitHub Releases for node instead of trusting mise ls-remote", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        published_at: "2026-12-09T18:00:00Z",
        html_url: "https://github.com/nodejs/node/releases/tag/v24.24.0",
      }),
    );
    const result = await lookupPinRelease("node", "24.24.0", noLookup);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.github.com/repos/nodejs/node/releases/tags/v24.24.0",
      { signal: expect.any(AbortSignal) },
    );
    expect(result).toEqual({
      released: "2026-12-09T18:00:00.000Z",
      source: "https://github.com/nodejs/node/releases/tag/v24.24.0",
    });
  });

  test("queries python-build-standalone GitHub Releases for mise-lock:python", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        published_at: "2026-12-01T17:37:37Z",
        html_url:
          "https://github.com/astral-sh/python-build-standalone/releases/tag/20261201",
      }),
    );
    const result = await lookupPinRelease(
      "mise-lock:python",
      "3.15.2+20261201",
      noLookup,
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/20261201",
      { signal: expect.any(AbortSignal) },
    );
    expect(result).toEqual({
      released: "2026-12-01T17:37:37.000Z",
      source:
        "https://github.com/astral-sh/python-build-standalone/releases/tag/20261201",
    });
  });

  test("queries GitHub Releases for ci-image:pwsh and ci-image:psscriptanalyzer", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          published_at: "2026-11-10T20:18:47Z",
          html_url:
            "https://github.com/PowerShell/PowerShell/releases/tag/v7.7.0",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          published_at: "2026-03-20T19:39:32Z",
          html_url:
            "https://github.com/PowerShell/PSScriptAnalyzer/releases/tag/1.25.0",
        }),
      );
    expect(await lookupPinRelease("ci-image:pwsh", "7.7.0", noLookup)).toEqual({
      released: "2026-11-10T20:18:47.000Z",
      source: "https://github.com/PowerShell/PowerShell/releases/tag/v7.7.0",
    });
    expect(
      await lookupPinRelease("ci-image:psscriptanalyzer", "1.25.0", noLookup),
    ).toEqual({
      released: "2026-03-20T19:39:32.000Z",
      source:
        "https://github.com/PowerShell/PSScriptAnalyzer/releases/tag/1.25.0",
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://api.github.com/repos/PowerShell/PowerShell/releases/tags/v7.7.0",
      { signal: expect.any(AbortSignal) },
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/PowerShell/PSScriptAnalyzer/releases/tags/1.25.0",
      { signal: expect.any(AbortSignal) },
    );
  });
});
