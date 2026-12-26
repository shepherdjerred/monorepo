import { access, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  isRenovateUpdateEligible,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type * as enrichmentStore from "#activities/ops/renovate-delta/s3-cache.ts";
import { createScratchWorkspace } from "#activities/remediation/codex-pr-remediation-git.ts";
import { runCommand } from "#activities/scout/scout-season-refresh-git.ts";
import { actualPinFile, expectedPinFile } from "./bundle/pins.ts";
import { choicePrompt } from "./bundle-choice.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";
import {
  canBundleTogether,
  isSecurityFastTrackCandidate,
  targetArtifactPaths,
} from "./bundle-policy.ts";
import { sandboxBundleVerification } from "./bundle-sandbox.ts";
import { missingVerification } from "./bundle-verification-plan.ts";
import {
  inspectProposedRenovateBundle,
  readBundleDiff,
  verifyPreparedRenovateBundleOffline,
} from "./bundle-verify.ts";
import {
  executeRenovateBundle,
  proposeRenovateBundle,
  type VerifiedRenovateBundle,
} from "./bundle.ts";
import { renovateAutomationActivities } from "./index.ts";

const proposalReads = vi.hoisted(() => ({
  readRanking: vi.fn(),
  readDispatch: vi.fn(),
  readEnrichment: vi.fn(),
}));

vi.mock("./store.ts", () => ({
  createRenovateStore: () => proposalReads,
}));
vi.mock(
  "#activities/ops/renovate-delta/s3-cache.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof enrichmentStore>()),
    readLatestRenovateEnrichment: proposalReads.readEnrichment,
  }),
);

const samplePath = "packages/sample/package.json";
const baseManifest = {
  name: "sample",
  scripts: { test: "bun test" },
  dependencies: { first: "^1.0.0", second: "^1.0.0" },
};

function target(packageName = "first"): RenovateTarget {
  return {
    manager: "npm",
    packageName,
    datasource: "npm",
    filePath: samplePath,
    currentValue: "^1.0.0",
    targetValue: "^2.0.0",
    currentVersion: "1.0.0",
    targetVersion: "2.0.0",
    currentDigest: null,
    digest: null,
  };
}

function candidate(id = "first", pin = target(id)): RankedRenovateUpdate {
  return {
    id,
    name: id,
    ecosystem: "npm",
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "Compatible major update used by sample.",
    evidenceUrls: [],
    bake: {
      state: "ready",
      latestReleaseAt: "2026-07-01T00:00:00.000Z",
      eligibleAt: "2026-08-01T00:00:00.000Z",
      reason: "Aged",
    },
    blockers: [],
    targets: [pin],
  };
}

function sandboxRepo(
  manifest = baseManifest,
  rootManifest?: typeof baseManifest,
) {
  const verification: string[] = [];
  return {
    verification,
    deps: {
      which: () => "tool-present",
      now: () => Date.parse("2026-08-02T00:00:00.000Z"),
      cloneRepo: async (repoDir: string) => {
        await Bun.write(`${repoDir}/${samplePath}`, JSON.stringify(manifest), {
          createPath: true,
        });
        await Bun.write(`${repoDir}/bun.lock`, "base-lock\n");
        const files = [samplePath, "bun.lock"];
        if (rootManifest !== undefined) {
          await Bun.write(
            `${repoDir}/package.json`,
            JSON.stringify(rootManifest),
          );
          files.push("package.json");
        }
        await runCommand(["git", "init", "--initial-branch=main"], {
          cwd: repoDir,
        });
        await runCommand(["git", "add", "--", ...files], {
          cwd: repoDir,
        });
        await runCommand(
          [
            "git",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--no-verify",
            "-m",
            "fixture",
          ],
          { cwd: repoDir },
        );
      },
      commandRunner: (
        command: string[],
        options: Parameters<typeof runCommand>[1],
      ) => {
        if (command[0] === "git") return runCommand(command, options);
        verification.push(command.join(" "));
        return Promise.resolve("");
      },
    },
  };
}

async function editPins(
  repoDir: string,
  included: readonly string[],
  manifest = baseManifest,
): Promise<string> {
  const dependencies = {
    ...manifest.dependencies,
    ...Object.fromEntries(included.map((name) => [name, "^2.0.0"])),
  };
  await Bun.write(
    `${repoDir}/${samplePath}`,
    JSON.stringify({ ...manifest, dependencies }),
  );
  await Bun.write(`${repoDir}/bun.lock`, "verified-lock\n");
  return JSON.stringify({ included, oversized: [] });
}

function mockProposalRanking(
  candidates: RankedRenovateUpdate[],
  baseSha = "a".repeat(40),
) {
  const snapshot: RenovateRankingSnapshot = {
    scannedAt: new Date().toISOString(),
    baseSha,
    coverage: "complete",
    warnings: [],
    candidates,
  };
  proposalReads.readRanking.mockResolvedValueOnce(snapshot);
  proposalReads.readDispatch.mockResolvedValueOnce({
    value: { dispositions: {}, publications: {} },
  });
}

describe("Renovate exact bundle pins", () => {
  test.each([
    ["xenforo", "custom.xenforo", samplePath],
    ["the-storm/paper", "custom.storm-paper", samplePath],
    ["the-storm/geyser-line", "custom.storm-geyser-lines", samplePath],
    ["the-storm/floodgate", "custom.storm-floodgate", samplePath],
    ["the-storm/citizens-build", "custom.storm-citizens", samplePath],
    ["the-storm/Chunky", "custom.modrinth", "packages/mc-harness/src/pins.ts"],
    [
      "the-storm/BlueMap",
      "github-releases",
      "packages/the-storm/server/plugins.json",
    ],
    [
      "iw4x/launcher",
      "github-releases",
      "packages/glitter-boys-launcher/catalog.json",
    ],
    [
      "dotnet-runtime",
      "dotnet-version",
      "packages/media/scripts/regex-oracle/RegexOracle.csproj",
    ],
    ...[
      "unmined/unmined-cli",
      "bluemap/archive-cli",
      "woodpecker-ci/plugin-git",
      "woodpeckerci/plugin-git",
      "dotnet-sdk",
      "jdx/mise",
      "wine-mirror/wine",
      "winehq-stable",
      "rust-lang/rustup",
      "rust-cross/cargo-xwin",
      "Winetricks/winetricks",
      "ryanoasis/nerd-fonts",
      "realm/SwiftLint",
      "ffsubsync",
      "git-ecosystem/git-credential-manager",
      "sublimehq/package_control",
      "Homebrew/install",
    ].map((name) => [name, "github-releases", samplePath]),
    ["docker.io/library/swift", "docker", "ci/ci-image/Dockerfile"],
    ["argo-cd", "helm", samplePath],
  ])("holds manual target %s", (name, datasource, filePath) => {
    expect(
      hasManualOnlyTarget(
        candidate(name, { ...target(name), datasource, filePath }),
      ),
    ).toBe(true);
  });

  test("does not hold unrelated updates", () => {
    expect(hasManualOnlyTarget(candidate())).toBe(false);
    expect(
      hasManualOnlyTarget(
        candidate("other-plugin", {
          ...target("other-plugin"),
          datasource: "custom.modrinth",
        }),
      ),
    ).toBe(false);
  });
  test("allows small majors after their bake date and rejects a premature ready claim", () => {
    const update = candidate();
    expect(
      isRenovateUpdateEligible(update, Date.parse("2026-07-31T23:59:59.999Z")),
    ).toBe(false);
    expect(
      isRenovateUpdateEligible(update, Date.parse("2026-08-01T00:00:00.000Z")),
    ).toBe(true);
    for (const bake of [
      { ...update.bake, eligibleAt: null },
      { ...update.bake, latestReleaseAt: "2026-07-02T00:00:00.001Z" },
      { ...update.bake, latestReleaseAt: undefined },
    ]) {
      expect(
        isRenovateUpdateEligible(
          { ...update, bake },
          Date.parse("2026-08-01T00:00:00Z"),
        ),
      ).toBe(false);
    }
    expect(
      isRenovateUpdateEligible(
        { ...update, effort: "l" },
        Date.parse("2026-08-02"),
      ),
    ).toBe(false);
  });
});

describe("Renovate exact bundle pin verification", () => {
  test("verifies the exact dependency keys without accepting a changed test gate", () => {
    const baseline = JSON.stringify(baseManifest);
    const expected = expectedPinFile(samplePath, baseline, [target()]);
    const upgraded = {
      ...baseManifest,
      dependencies: { ...baseManifest.dependencies, first: "^2.0.0" },
    };
    expect(expected).toBe(actualPinFile(samplePath, JSON.stringify(upgraded)));
    expect(expected).not.toBe(
      actualPinFile(
        samplePath,
        JSON.stringify({ ...upgraded, scripts: { test: "true" } }),
      ),
    );
    expect(expected).not.toBe(
      actualPinFile(
        samplePath,
        JSON.stringify({
          ...upgraded,
          dependencies: { first: "^2.0.0", second: "^2.0.0" },
        }),
      ),
    );
    expect(
      expectedPinFile(samplePath, JSON.stringify(upgraded), [target()]),
    ).toBeUndefined();
  });

  test("requires the ranked old digest before deriving the new immutable pin", () => {
    const file = "packages/example/container.yml";
    const before = "image: example/service:4.0.0@sha256:old\n";
    const pin = {
      ...target("example/service"),
      filePath: file,
      currentValue: "4.0.0",
      targetValue: "4.0.0",
      currentDigest: "sha256:old",
      digest: "sha256:new",
    };
    expect(expectedPinFile(file, before, [pin])).toBe(
      "image: example/service:4.0.0@sha256:new\n",
    );
    expect(
      expectedPinFile(file, before, [{ ...pin, currentDigest: null }]),
    ).toBeUndefined();
    expect(
      expectedPinFile(file, before.replace("sha256:old", "sha256:changed"), [
        pin,
      ]),
    ).toBeUndefined();
  });

  test.each([
    "first: registry.example/first:9.0.0\nsecond: registry.example/second:1.2.3\n",
    "first: registry.example/first:9.0.0, second: registry.example/second:1.2.3\n",
    "second: registry.example/first-alias:1.2.3\n",
    "# first: registry.example/first:1.2.3\nfirst: registry.example/first:9.0.0\n",
    "image: 1.2.3\n",
  ])(
    "rejects a unique old version outside its own declaration: %j",
    (before) => {
      const filePath = "container.yaml";
      const pin = {
        ...target("registry.example/first"),
        filePath,
        currentValue: "1.2.3",
        targetValue: "2.0.0",
      };
      expect(expectedPinFile(filePath, before, [pin])).toBeUndefined();
    },
  );

  test("uses an exact declaration or adjacent package hint to disambiguate repeated versions", () => {
    const filePath = "versions.toml";
    const before = [
      "# renovate: datasource=docker depName=custom-caddy packageName=caddy",
      'CADDY = "1.2.3"',
      "# renovate: datasource=docker depName=caddy-other",
      'OTHER_CADDY = "1.2.3"',
      'rust = "1.2.3"',
      "",
    ].join("\n");
    const pin = {
      ...target("caddy"),
      filePath,
      currentValue: "1.2.3",
      targetValue: "2.0.0",
    };
    expect(
      expectedPinFile(filePath, before, [pin, { ...pin, packageName: "rust" }]),
    ).toBe(
      before
        .replace('CADDY = "1.2.3"', 'CADDY = "2.0.0"')
        .replace('rust = "1.2.3"', 'rust = "2.0.0"'),
    );
  });

  test("binds the companion commit to the same hinted version", () => {
    const filePath = "Dockerfile";
    const before = [
      "# renovate: datasource=github-tags depName=example/project",
      'ARG PROJECT_VERSION="1.2.3"',
      `ARG PROJECT_COMMIT=${"a".repeat(40)}`,
      "",
    ].join("\n");
    const pin = {
      ...target("example/project"),
      filePath,
      currentValue: "1.2.3",
      targetValue: "2.0.0",
      currentDigest: "a".repeat(40),
      digest: "b".repeat(40),
    };
    expect(expectedPinFile(filePath, before, [pin])).toBe(
      before.replace("1.2.3", "2.0.0").replace("a".repeat(40), "b".repeat(40)),
    );
    expect(
      expectedPinFile(
        filePath,
        before.replace("PROJECT_COMMIT=", "OTHER_COMMIT="),
        [pin],
      ),
    ).toBeUndefined();
  });

  test("separates alternatives for the same pin, while grouping compatible dependencies", () => {
    expect(
      canBundleTogether(candidate(), candidate("alternative", target())),
    ).toBe(false);
    expect(canBundleTogether(candidate(), candidate("second"))).toBe(true);
  });

  test("isolates security fast-track candidates from routine updates and scopes --minimum-release-age=0", () => {
    const now = Date.parse("2026-08-02T00:00:00.000Z");
    const routine = candidate("first");
    const fastTrack: RankedRenovateUpdate = {
      ...candidate("second"),
      urgency: "high",
      securityAdvisory: {
        ids: ["GHSA-crit-1"],
        maxSeverity: "CRITICAL",
        source: "osv",
      },
      bake: {
        state: "ready",
        latestReleaseAt: "2026-08-01T12:00:00.000Z",
        eligibleAt: "2026-08-01T12:00:00.000Z",
        reason: "Security fast-track",
      },
    };
    const agedSecurity: RankedRenovateUpdate = {
      ...fastTrack,
      id: "third",
      name: "third",
      targets: [target("third")],
      bake: {
        state: "ready",
        latestReleaseAt: "2026-06-01T00:00:00.000Z",
        eligibleAt: "2026-06-01T00:00:00.000Z",
        reason: "Aged security update",
      },
    };

    expect(isSecurityFastTrackCandidate(routine, now)).toBe(false);
    expect(isSecurityFastTrackCandidate(fastTrack, now)).toBe(true);
    expect(isSecurityFastTrackCandidate(agedSecurity, now)).toBe(false);

    // Security fast-track (<30d) must never bundle with routine or another fast-track update.
    expect(canBundleTogether(fastTrack, routine, now)).toBe(false);
    expect(canBundleTogether(routine, fastTrack, now)).toBe(false);
    expect(
      canBundleTogether(
        fastTrack,
        { ...fastTrack, id: "other", targets: [target("other")] },
        now,
      ),
    ).toBe(false);
    // An already >=30d old security update can bundle normally with routine updates.
    expect(canBundleTogether(agedSecurity, routine, now)).toBe(true);

    // Prompt rules: routine keeps 30d rule; isolated fast-track allows --minimum-release-age=0.
    const routinePrompt = choicePrompt([routine], undefined, now);
    expect(routinePrompt).toContain("at least 30 full days ago");
    expect(routinePrompt).not.toContain("--minimum-release-age=0");

    const fastTrackPrompt = choicePrompt([fastTrack], undefined, now);
    expect(fastTrackPrompt).toContain("--minimum-release-age=0");
    expect(fastTrackPrompt).toContain("isolated security fast-track bundle");

    // Defense-in-depth: a mixed list never enables --minimum-release-age=0.
    const mixedPrompt = choicePrompt([fastTrack, routine], undefined, now);
    expect(mixedPrompt).not.toContain("--minimum-release-age=0");
  });
});

describe("Renovate independent verification", () => {
  test("does not walk to the filesystem root for an unsafe target path", () => {
    expect(
      targetArtifactPaths(
        { ...target(), manager: "cargo", filePath: "/invalid/Cargo.toml" },
        new Set(),
      ),
    ).toEqual([]);
    expect(
      targetArtifactPaths(
        { ...target(), manager: "cargo", filePath: "valid/child/Cargo.toml" },
        new Set(["valid/Cargo.lock"]),
      ),
    ).toEqual(["valid/Cargo.lock"]);
  });

  test("finds a root solution for a nested locked project", () => {
    const repo = {
      repoDir: "/scratch",
      baseSha: "base",
      commandRunner: runCommand,
      trackedPaths: new Set([
        "App.sln",
        "src/App/App.csproj",
        "src/App/packages.lock.json",
      ]),
    };
    const update = candidate("dotnet", {
      ...target("NodaTime"),
      filePath: "src/App/App.csproj",
      manager: "nuget",
    });
    expect(missingVerification(repo, update, () => "dotnet")).toBeUndefined();
    expect(
      missingVerification(
        {
          ...repo,
          trackedPaths: new Set([
            "unrelated/App.sln",
            "src/App/packages.lock.json",
          ]),
        },
        update,
        () => "dotnet",
      ),
    ).toContain("No locked dotnet verification project");
  });

  test("verifies a new bracketed path even beside a previously tracked glob match", async () => {
    const workspace = await createScratchWorkspace("renovate-literal-test");
    const { repoDir } = workspace;
    const file = "packages/sample/routes/[id].ts";
    try {
      await sandboxRepo().deps.cloneRepo(repoDir);
      const globMatch = "packages/sample/routes/i.ts";
      await Bun.write(`${repoDir}/${globMatch}`, "export const route = 1;\n", {
        createPath: true,
      });
      await runCommand(["git", "add", "--", globMatch], { cwd: repoDir });
      await Bun.write(`${repoDir}/${file}`, "export const route = 2;\n");
      const first = await readBundleDiff(repoDir, [file], runCommand);
      expect(first).toContain(`+++ b/${file}`);
      expect(first).not.toContain(globMatch);
      await Bun.write(`${repoDir}/${file}`, "export const route = 3;\n");
      const after = await readBundleDiff(repoDir, [file], runCommand);
      expect(after).toMatch(/\+export const route = 3;\n$/u);
      expect(after).not.toBe(first);
    } finally {
      await workspace.cleanup();
    }
  });

  test.each([
    { args: ["uv", "sync", "--locked"], network: false },
    {
      args: ["uv", "sync", "--frozen", "--no-build", "--no-python-downloads"],
      network: false,
    },
    {
      args: [
        "uv",
        "sync",
        "--frozen",
        "--no-build",
        "--no-install-local",
        "--no-python-downloads",
      ],
      network: true,
    },
    { args: ["uv", "sync", "--locked", "--offline"], network: false },
    {
      args: ["uv", "run", "--offline", "--no-sync", "python", "-m", "unittest"],
      network: false,
    },
    { args: ["dotnet", "restore", "--locked-mode", "App.sln"], network: false },
  ])(
    "isolates network for the verification command %j",
    async ({ args, network }) => {
      const commandRunner = vi.fn((_args: string[]) => Promise.resolve(""));
      const runner = sandboxBundleVerification({
        tempDir: "/tmp/scratch",
        repoDir: "/tmp/scratch/monorepo",
        commandRunner,
      });
      await runner(args, { cwd: "/tmp/scratch/monorepo" });
      const wrapped = commandRunner.mock.calls[0]?.[0] ?? [];
      expect(wrapped.slice(wrapped.indexOf("--") + 1)).toEqual(args);
      expect(wrapped.includes("--share-net")).toBe(network);
    },
  );
});

describe("Renovate proposal canary input", () => {
  test("loads only the requested eligible candidate from the stored ranking", async () => {
    const earlier = { ...candidate(), id: "a".repeat(64) };
    const requested = { ...candidate("second"), id: "b".repeat(64) };
    const summary = { packageName: "second", state: "complete" };
    mockProposalRanking([earlier, requested]);
    proposalReads.readEnrichment.mockResolvedValueOnce({
      [earlier.id]: [{ packageName: "first", state: "complete" }],
      [requested.id]: [summary],
    });

    await expect(
      renovateAutomationActivities.loadRenovateProposalCanary(requested.id),
    ).resolves.toEqual({
      candidates: [requested],
      rankedBaseSha: "a".repeat(40),
      enrichmentByCandidate: { [requested.id]: [summary] },
    });
  });

  test.each([
    { label: "absent", requestedId: "c".repeat(64) },
    { label: "ineligible", requestedId: "b".repeat(64) },
  ])(
    "rejects an $label requested candidate before loading optional summaries",
    async ({ requestedId }) => {
      const eligible = { ...candidate(), id: "a".repeat(64) };
      const ineligible = {
        ...candidate("second"),
        id: "b".repeat(64),
        needed: false,
      };
      mockProposalRanking([eligible, ineligible]);
      const previousReads = proposalReads.readEnrichment.mock.calls.length;

      await expect(
        renovateAutomationActivities.loadRenovateProposalCanary(requestedId),
      ).rejects.toMatchObject({
        message:
          "The requested candidate is unavailable for Renovate proposal verification.",
        nonRetryable: true,
      });
      expect(proposalReads.readEnrichment).toHaveBeenCalledTimes(previousReads);
    },
  );

  test("offers up to twelve usable pins after stale candidates even if release-note storage fails", async () => {
    const ids = Array.from({ length: 13 }, (_, index) =>
      String(index).padStart(2, "0"),
    );
    const stale = ids.map((id) => candidate(`stale-${id}`));
    const usable = ids.map((id) => candidate(`usable-${id}`));
    const manifest = {
      ...baseManifest,
      dependencies: {
        ...baseManifest.dependencies,
        ...Object.fromEntries(usable.map(({ id }) => [id, "^1.0.0"])),
      },
    };
    const { deps } = sandboxRepo(manifest);
    const workspace = await createScratchWorkspace("renovate-proposal-test");
    try {
      await deps.cloneRepo(workspace.repoDir);
      const baseSha = await runCommand(["git", "rev-parse", "HEAD"], {
        cwd: workspace.repoDir,
      });
      mockProposalRanking([...stale, ...usable], baseSha);
      proposalReads.readEnrichment.mockRejectedValueOnce(
        new Error("S3 timeout"),
      );
      const input =
        await renovateAutomationActivities.loadRenovateProposalCanary();
      expect(input?.enrichmentByCandidate).toEqual({});
      if (input === undefined) throw new Error("Missing proposal input");

      const runBundleTurn = vi.fn(
        async ({ repoDir, prompt }: { repoDir: string; prompt: string }) => {
          const offered: unknown = JSON.parse(
            prompt.slice(prompt.lastIndexOf("\n\n") + 2),
          );
          expect(offered).toEqual(
            usable
              .slice(0, 12)
              .map((entry) => ({ ...entry, releaseNoteSummaries: [] })),
          );
          return await editPins(repoDir, ["usable-00"], manifest);
        },
      );
      const { result } = await proposeRenovateBundle(input, {
        ...deps,
        createWorkspace: () => Promise.resolve(workspace),
        cloneRepo: () => Promise.resolve(),
        runBundleTurn,
      });
      expect(runBundleTurn).toHaveBeenCalledTimes(1);
      expect(result.candidateIds).toEqual(["usable-00"]);
      expect(result.dispositions.map(({ id, status }) => [id, status])).toEqual(
        stale.map(({ id }) => [id, "stale"]),
      );
    } finally {
      await workspace.cleanup();
    }
  });

  test("keeps later usable summaries when earlier optional evidence exceeds its budget", async () => {
    const candidates = [candidate("first"), candidate("second")];
    mockProposalRanking(candidates);
    const summary = { packageName: "second", state: "complete" };
    proposalReads.readEnrichment.mockResolvedValueOnce({
      first: [{ packageName: "é".repeat(70_000), state: "complete" }],
      second: [summary],
    });

    await expect(
      renovateAutomationActivities.loadRenovateProposalCanary(),
    ).resolves.toEqual({
      candidates,
      rankedBaseSha: "a".repeat(40),
      enrichmentByCandidate: { second: [summary] },
    });
  });

  test("rejects an oversized required candidate pool before reading optional summaries", async () => {
    mockProposalRanking([{ ...candidate(), rationale: "é".repeat(1_050_000) }]);
    const previousReads = proposalReads.readEnrichment.mock.calls.length;
    await expect(
      renovateAutomationActivities.loadRenovateProposalCanary(),
    ).rejects.toThrow("Temporal payload budget");
    expect(proposalReads.readEnrichment).toHaveBeenCalledTimes(previousReads);
  });
});

test.skipIf(process.platform === "win32")(
  "gives the isolated proposal broker read access to a worker-owned checkout parent",
  async () => {
    const workerUid = process.getuid?.();
    const providerGid = workerUid === 0 ? 1001 : process.getgid?.();
    if (workerUid === undefined || providerGid === undefined)
      throw new Error("The proposal broker requires Unix ownership");
    vi.stubEnv("AGENT_PROVIDER_UID", String(providerGid));
    try {
      const { deps } = sandboxRepo();
      let parent: string | undefined;
      const { result } = await proposeRenovateBundle(
        { candidates: [candidate()] },
        {
          ...deps,
          runBundleTurn: async ({ repoDir }) => {
            parent = path.dirname(repoDir);
            const directory = await stat(parent);
            expect(directory.uid).toBe(workerUid);
            expect(directory.gid).toBe(providerGid);
            expect(directory.mode & 0o777).toBe(0o750);
            return await editPins(repoDir, ["first"]);
          },
        },
      );
      expect(result.candidateIds).toEqual(["first"]);
      if (parent === undefined) throw new Error("Missing proposal workspace");
      await expect(access(parent)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

describe("Renovate bundle admission", () => {
  test.each([
    { reservedPaths: [], status: "oversized", reason: "monorepo-wide run" },
    { reservedPaths: ["package.json"], status: "reserved", reason: "open PR" },
  ])(
    "reports the root update as $status and verifies the package-local Bun update",
    async ({ reservedPaths, status, reason }) => {
      const root = candidate("root", { ...target(), filePath: "package.json" });
      const local = candidate();
      const { deps, verification } = sandboxRepo(baseManifest, {
        ...baseManifest,
        name: "root",
      });
      const publish = vi.fn(() =>
        Promise.resolve({ status: "queued" as const, reason: "CI busy" }),
      );
      const result = await executeRenovateBundle(
        { candidates: [root, local], reservedPaths },
        publish,
        {
          ...deps,
          runBundleTurn: ({ repoDir, prompt }) => {
            const offered: unknown = JSON.parse(
              prompt.slice(prompt.lastIndexOf("\n\n") + 2),
            );
            expect(offered).toEqual([{ ...local, releaseNoteSummaries: [] }]);
            return editPins(repoDir, [local.id]);
          },
        },
      );

      expect(result.candidateIds).toEqual([local.id]);
      expect(result.dispositions).toEqual([
        { id: root.id, status, reason: expect.stringContaining(reason) },
      ]);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(verification).toContain(
        "bunx --no-install turbo run build typecheck test lint test:extended --filter=...[HEAD] --continue",
      );
    },
  );
});

describe("Renovate offline verification", () => {
  test("checks the exact proposal with a read-only index and different Git abbreviations", async ({
    onTestFinished,
  }) => {
    const { deps, verification } = sandboxRepo();
    const workspace = await createScratchWorkspace("native-verification-test");
    onTestFinished(workspace.cleanup);
    const { repoDir, tempDir } = workspace;
    await deps.cloneRepo(repoDir);
    await runCommand(["git", "config", "--local", "core.abbrev", "10"], {
      cwd: repoDir,
    });
    const baseSha = await runCommand(["git", "rev-parse", "HEAD"], {
      cwd: repoDir,
    });
    await editPins(repoDir, ["first"]);
    const input = {
      repoDir,
      tempDir,
      baseSha,
      candidates: [candidate()],
      reservedPaths: new Set<string>(),
      trackedPaths: new Set(["bun.lock", samplePath]),
      commandRunner: deps.commandRunner,
    };
    const expected = await inspectProposedRenovateBundle(input);
    expect(expected.patch).toMatch(
      /^index [a-f0-9]{40}\.\.[a-f0-9]{40} 100644$/mu,
    );
    await runCommand(["git", "config", "--local", "core.abbrev", "8"], {
      cwd: repoDir,
    });
    const offlineInput = {
      ...input,
      expected,
      bunCacheDir: `${tempDir}/verification-cache`,
      commandRunner: (
        args: string[],
        options: Parameters<typeof runCommand>[1],
      ) => {
        expect(args).not.toContain("reset");
        expect(args).not.toContain("-N");
        return deps.commandRunner(args, options);
      },
    };
    await expect(
      verifyPreparedRenovateBundleOffline({
        ...offlineInput,
        expected: { ...expected, patch: `${expected.patch}\n` },
      }),
    ).rejects.toThrow("different proposal patch");
    expect(verification).toEqual([]);
    const verified = await verifyPreparedRenovateBundleOffline(offlineInput);
    expect(verified.patch).toBe(expected.patch);
    expect(verification[0]).toBe(
      "bun install --frozen-lockfile --ignore-scripts --offline",
    );
    expect(verification).toContain(
      "bunx --no-install turbo run build typecheck test lint test:extended --filter=...[HEAD] --continue --env-mode=loose --concurrency=1",
    );
  });
});

describe("Renovate bundle executor", () => {
  test("prepares an isolated proposal without executing affected build or test commands", async () => {
    const { deps, verification } = sandboxRepo();
    const { bundle, result } = await proposeRenovateBundle(
      { candidates: [candidate()] },
      {
        ...deps,
        runBundleTurn: ({ repoDir }) => editPins(repoDir, ["first"]),
      },
    );
    expect(result.candidateIds).toEqual(["first"]);
    expect(result.publication).toBeUndefined();
    expect(bundle?.changedFiles).toEqual(["bun.lock", samplePath]);
    expect(bundle?.patch).toContain('"first":"^2.0.0"');
    expect(bundle).not.toHaveProperty("verificationSummary");
    expect(verification).toEqual([]);
  });
  test("refuses a direct bundle request containing a XenForo target", async () => {
    const xenforo = candidate("xenforo", {
      ...target("xenforo"),
      datasource: "custom.xenforo",
    });
    const publish = vi.fn();
    const createWorkspace = vi.fn();
    const result = await executeRenovateBundle(
      { candidates: [xenforo] },
      publish,
      { createWorkspace },
    );
    expect(result.candidateIds).toEqual([]);
    expect(createWorkspace).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
  test("passes the verified patch to publication after cleaning the disposable checkout", async () => {
    const { deps, verification } = sandboxRepo();
    let proposalDir: string | undefined;
    const publish = vi.fn(async (bundle: VerifiedRenovateBundle) => {
      if (proposalDir === undefined)
        throw new Error("Missing proposal checkout");
      await expect(access(proposalDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(bundle.changedFiles).toEqual(["bun.lock", samplePath]);
      expect(bundle.patch).toContain(
        `diff --git a/${samplePath} b/${samplePath}`,
      );
      expect(bundle.patch).toContain('"first":"^2.0.0"');
      expect(bundle.diffSha256).toBe(
        new Bun.CryptoHasher("sha256").update(bundle.patch).digest("hex"),
      );
      expect(bundle.demo).toContain("^1.0.0");
      expect(bundle.demo).toContain("^2.0.0");
      return {
        status: "published" as const,
        prUrl: "https://example.invalid/42",
        prNumber: 42,
        headSha: "verified",
      };
    });
    const result = await executeRenovateBundle(
      { candidates: [candidate(), candidate("second")] },
      publish,
      {
        ...deps,
        runBundleTurn: ({ repoDir }) => {
          proposalDir = repoDir;
          return editPins(repoDir, ["first", "second"]);
        },
      },
    );
    expect(result).toMatchObject({
      candidateIds: ["first", "second"],
      attemptedCandidateIds: ["first", "second"],
      dispositions: [],
      publication: { status: "published", prNumber: 42 },
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(verification).toEqual([
      "bun install --frozen-lockfile --ignore-scripts",
      "bunx --no-install turbo run build typecheck test lint test:extended --filter=...[HEAD] --continue",
    ]);
  });

  test("rejects an invalid group, retries from a fresh checkout, and keeps the partner queued", async () => {
    const { deps } = sandboxRepo();
    let runs = 0;
    const publish = vi.fn(() =>
      Promise.resolve({ status: "queued" as const, reason: "CI busy" }),
    );
    const result = await executeRenovateBundle(
      { candidates: [candidate(), candidate("second")] },
      publish,
      {
        ...deps,
        runBundleTurn: async ({ repoDir }) => {
          runs += 1;
          if (runs === 1) {
            await Bun.write(
              `${repoDir}/bypass.ts`,
              "throw new Error('unrelated');\n",
            );
            return editPins(repoDir, ["first", "second"]);
          }
          expect(await Bun.file(`${repoDir}/bypass.ts`).exists()).toBe(false);
          return editPins(repoDir, ["first"]);
        },
      },
    );
    expect(runs).toBe(2);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      candidateIds: ["first"],
      attemptedCandidateIds: ["first"],
      publication: { status: "queued", reason: "CI busy" },
    });
  });

  test("leaves open-lockfile work queued and surfaces exact dedicated proof", async () => {
    const { deps } = sandboxRepo();
    const runBundleTurn = vi.fn(() => Promise.resolve(undefined));
    const publish = vi.fn(() =>
      Promise.resolve({ status: "queued" as const, reason: "unused" }),
    );
    const native = candidate("platform", {
      ...target("gpui-kit"),
      manager: "cargo",
      filePath: "packages/scout-for-lol/packages/desktop/Cargo.toml",
    });
    const result = await executeRenovateBundle(
      { candidates: [candidate(), native], reservedPaths: ["bun.lock"] },
      publish,
      { ...deps, runBundleTurn },
    );
    expect(result).toMatchObject({
      candidateIds: [],
      attemptedCandidateIds: ["platform"],
      dispositions: [
        {
          id: "first",
          status: "reserved",
          reason: expect.stringContaining("open PR"),
        },
        {
          id: "platform",
          status: "blocked",
          reason: expect.stringContaining("Windows verification"),
        },
      ],
    });
    expect(runBundleTurn).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
