import { describe, expect, test } from "vitest";
import { isRenovateUpdateEligible } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { readRenovateAdvisories } from "#activities/renovate/ranking-advisories.ts";
import { rankLookupTargets } from "#activities/renovate/ranking-assess.ts";
import { installedVersionEvidence } from "#activities/renovate/ranking-evidence/ranking-lock-evidence.ts";
import { parseRenovateLookupInventory } from "#activities/renovate/ranking-report.ts";
import { addBunLockfileUpdates } from "./ranking-bun-lockfile.ts";

const now = new Date("2026-12-23T12:00:00Z");
const policy = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
};
const aged = "2026-10-01T00:00:00Z";
const young = "2026-12-20T00:00:00Z";

function resolver(
  installed: Record<string, string>,
  catalog?: Record<string, string>,
) {
  const specs = Object.fromEntries(
    Object.keys(installed).map((name) => [
      name,
      catalog?.[name] === undefined ? "^1.0.0" : "catalog:",
    ]),
  );
  const lock = {
    lockfileVersion: 1,
    ...(catalog === undefined ? {} : { catalog }),
    workspaces: {
      "": {},
      "packages/a": { name: "a", dependencies: specs },
      "packages/b": { name: "b", dependencies: specs },
    },
    packages: Object.fromEntries(
      Object.entries(installed).map(([name, version]) => [
        name,
        [`${name}@${version}`],
      ]),
    ),
  };
  return installedVersionEvidence(
    ["bun.lock"],
    new Map([["bun.lock", JSON.stringify(lock)]]),
  );
}

function dependency(name: string, extra: Record<string, unknown> = {}) {
  return {
    depName: name,
    datasource: "npm",
    depType: "dependencies",
    currentValue: "^1.0.0",
    currentVersion: "1.9.0",
    updates: [],
    ...extra,
  };
}

function report(packageFiles: Record<string, unknown>) {
  return { repositories: { local: { packageFiles } } };
}

function bunReport(...deps: Record<string, unknown>[]) {
  return report({ bun: [{ packageFile: "packages/a/package.json", deps }] });
}

function packument(
  releases: Record<string, string>,
  extra: Record<string, object> = {},
) {
  const versions = Object.keys(releases);
  return {
    "dist-tags": { latest: versions.at(-1) },
    versions: Object.fromEntries(
      versions.map((version) => [version, extra[version] ?? {}]),
    ),
    time: releases,
  };
}

function registry(
  body: unknown,
  requests: { url: string; init: RequestInit | undefined }[] = [],
) {
  return (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    return Promise.resolve(Response.json(body));
  };
}

async function targets(
  input: unknown,
  body: unknown,
  resolve = resolver({ pkg: "1.0.0" }),
  config: Record<string, unknown> = policy,
) {
  const result = await addBunLockfileUpdates(input, config, {
    resolveInstalledVersion: resolve,
    now,
    fetchImpl: registry(body),
  });
  return parseRenovateLookupInventory(result.report, config, now, {
    resolveInstalledVersion: resolve,
  }).targets;
}

describe("Bun lockfile updates", () => {
  test("adds an in-range update that stays blocked from publication", async () => {
    const found = await targets(
      bunReport(dependency("pkg")),
      packument({ "1.0.0": aged, "1.2.0": aged, "2.0.0": aged }),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      branch: "renovate/pkg-1.x-lockfile",
      updateType: "minor",
      installedVersion: "1.0.0",
      blocker: "This lockfile-only target needs exact resolution verification.",
      bake: { state: "ready" },
      target: {
        currentVersion: "1.0.0",
        currentValue: "^1.0.0",
        targetValue: "^1.0.0",
        targetVersion: "1.2.0",
      },
    });
  });

  test("preserves a waiting newest release for advisory assessment alongside an older aged release", async () => {
    const found = await targets(
      bunReport(dependency("pkg")),
      packument({ "1.0.1": aged, "1.1.0": young }),
    );
    expect(
      found.map(({ target, bake }) => [target.targetVersion, bake.state]),
    ).toEqual([
      ["1.1.0", "waiting"],
      ["1.0.1", "ready"],
    ]);
  });

  test("ignores prereleases, deprecations, and releases above latest", async () => {
    const found = await targets(bunReport(dependency("pkg")), {
      ...packument(
        {
          "1.0.1": aged,
          "1.1.0-beta.1": aged,
          "1.2.0": aged,
          "1.3.0": aged,
        },
        { "1.2.0": { deprecated: "broken" } },
      ),
      "dist-tags": { latest: "1.2.0" },
    });
    expect(found.map(({ target }) => target.targetVersion)).toEqual(["1.0.1"]);
  });

  test("makes no request for a current or exactly pinned dependency", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const input = bunReport(
      dependency("pkg", { currentVersion: "1.0.0" }),
      dependency("pkg", { currentValue: "1.0.0" }),
      dependency("pkg", { skipReason: "disabled" }),
    );
    const result = await addBunLockfileUpdates(input, policy, {
      resolveInstalledVersion: resolver({ pkg: "1.0.0" }),
      now,
      fetchImpl: registry({}, requests),
    });
    expect(requests).toEqual([]);
    expect(result).toEqual({ report: input, warnings: [] });
  });

  test("resolves root catalog entries and keeps other updates", async () => {
    const major = {
      branchName: "renovate/pkg-2.x",
      updateType: "major",
      newValue: "^2.0.0",
      newVersion: "2.0.0",
      releaseTimestamp: aged,
    };
    const entry = dependency("pkg", { depType: undefined, updates: [major] });
    const found = await targets(
      report({ jsonata: [{ packageFile: "package.json", deps: [entry] }] }),
      packument({ "1.3.0": aged, "2.0.0": aged }),
      resolver({ pkg: "1.0.0" }, { pkg: "^1.0.0" }),
    );
    expect(found.map(({ target }) => target.targetVersion)).toEqual([
      "2.0.0",
      "1.3.0",
    ]);
  });

  test("requests a package once for every workspace that declares it", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    await addBunLockfileUpdates(
      report({
        bun: ["a", "b"].map((name) => ({
          packageFile: `packages/${name}/package.json`,
          deps: [dependency("@scope/pkg")],
        })),
      }),
      policy,
      {
        resolveInstalledVersion: resolver({ "@scope/pkg": "1.0.0" }),
        now,
        fetchImpl: registry(packument({ "1.1.0": aged }), requests),
      },
    );
    expect(requests.map(({ url }) => url)).toEqual([
      "https://registry.npmjs.org/@scope%2fpkg",
    ]);
    expect(requests[0]?.init?.redirect).toBe("error");
    const headers = new Headers(requests[0]?.init?.headers);
    expect(headers.get("user-agent")).toBe("renovate-release-age-check");
    expect(headers.has("authorization")).toBe(false);
  });

  test.each([
    ["a rejected request", () => Promise.reject(new Error("offline"))],
    [
      "an error status",
      () => Promise.resolve(new Response(null, { status: 503 })),
    ],
    ["a malformed body", () => Promise.resolve(Response.json({}))],
  ])("warns with the package name after %s", async (_, fetchImpl) => {
    const result = await addBunLockfileUpdates(
      bunReport(dependency("pkg")),
      policy,
      {
        resolveInstalledVersion: resolver({ pkg: "1.0.0" }),
        now,
        fetchImpl,
      },
    );
    expect(result.warnings).toEqual([
      "npm release metadata could not be read for pkg; in-range updates may be missing.",
    ]);
  });

  test.each([
    [{ allowedVersions: "<1.2.0" }, ["1.1.0"]],
    [{ allowedVersions: String.raw`!/^1\.2\./` }, ["1.1.0"]],
    [{ enabled: false }, []],
    [{ enabled: false, matchUpdateTypes: ["patch"] }, ["1.2.0"]],
    [{ enabled: false, matchCurrentVersion: "<1.1.0" }, []],
    [{ enabled: false, matchCurrentVersion: ">=1.1.0" }, ["1.2.0"]],
    [{ enabled: false, matchPackageNames: ["!pkg"] }, ["1.2.0"]],
    [{ enabled: false, matchManagers: ["npm"] }, ["1.2.0"]],
  ])("applies the package rule %j", async (rule, expected) => {
    const found = await targets(
      bunReport(dependency("pkg")),
      packument({ "1.1.0": aged, "1.2.0": aged }),
      resolver({ pkg: "1.0.0" }),
      { ...policy, packageRules: [{ matchPackageNames: ["pkg"], ...rule }] },
    );
    expect(found.map(({ target }) => target.targetVersion)).toEqual(expected);
  });

  test("holds @opentelemetry/api below 1.10 under the repository rules", async () => {
    const config: unknown = await Bun.file(
      new URL("../../../../../../renovate.json", import.meta.url),
    ).json();
    const result = await addBunLockfileUpdates(
      bunReport(dependency("@opentelemetry/api")),
      config,
      {
        resolveInstalledVersion: resolver({ "@opentelemetry/api": "1.0.0" }),
        now,
        fetchImpl: registry(packument({ "1.9.1": aged, "1.10.0": aged })),
      },
    );
    expect(JSON.stringify(result.report)).toContain('"newVersion":"1.9.1"');
  });
});

describe("Bun lockfile security fast-track", () => {
  test("preserves a young-only in-range lockfile update for OSV fast-track and gates non-security waiting updates", async () => {
    const found = await targets(
      bunReport(dependency("pkg")),
      packument({ "1.0.0": aged, "1.1.0": young }),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.bake.state).toBe("waiting");

    const [routine] = rankLookupTargets(found, {
      advisories: new Map(),
      releases: new Map(),
      now,
    });
    expect(routine?.bake.state).toBe("waiting");
    expect(
      routine !== undefined && isRenovateUpdateEligible(routine, now.getTime()),
    ).toBe(false);

    const fetchImpl: typeof fetch = Object.assign(
      async (url: string | Request | URL) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href.includes("/v1/vulns/")) {
          return Response.json({ database_specific: { severity: "CRITICAL" } });
        }
        return Response.json({
          results: [{ vulns: [{ id: "GHSA-lock-crit" }] }, {}],
        });
      },
      { preconnect: fetch.preconnect },
    );
    const advisories = await readRenovateAdvisories(found, fetchImpl);
    const [fastTrack] = rankLookupTargets(found, {
      advisories,
      releases: new Map(),
      now,
    });
    expect(fastTrack?.securityAdvisory).toEqual({
      ids: ["GHSA-lock-crit"],
      maxSeverity: "CRITICAL",
      source: "osv",
    });
    expect(fastTrack?.bake.state).toBe("ready");
  });
});
