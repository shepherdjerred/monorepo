import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { asRecord, toStringRecord } from "../../../scripts/lib/json.ts";
import {
  carriedPromotionOutcome,
  parseCiImagePromotionOutcome,
  promotionOutcome,
} from "./ci-image-promotion-outcome.ts";
import {
  checkedOutSourceCommand,
  ciImagePromotionFiles,
  classifyCiImageRuntimePromotion,
  isCurrentSourceCandidate,
  localPromotionDecision,
  pendingFirstPinCoversCandidate,
  newestPinState,
  parseCiImageCandidate,
  parseCiImagePinState,
  parsePlaywrightVersionFile,
  playwrightPackageVersion,
  playwrightVersionFromDockerfile,
  PLAYWRIGHT_PACKAGE_TARGETS,
  PLAYWRIGHT_VERSION_FILE,
  rewritePlaywrightPackage,
  serializedState,
  stateFromCandidate,
  verifyDigestFile,
} from "./update-ci-image-pin-core.ts";
import {
  isMissingGitPathResult,
  sourceFingerprintAtRevisionWith,
  type GitCommandOutput,
} from "./maintenance/source-fingerprint.ts";

const PLAYWRIGHT_CLIENTS = new Set([
  "playwright",
  "playwright-core",
  "@playwright/test",
]);
const PINNED_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
] as const;

/** Every exact-semver Playwright client pin across the root workspaces. */
async function exactPlaywrightPins(
  repoRoot: URL,
): Promise<{ key: string; version: string }[]> {
  const workspaces = asRecord(
    await Bun.file(new URL("package.json", repoRoot)).json(),
  )?.["workspaces"];
  if (!Array.isArray(workspaces)) {
    throw new TypeError("root package.json has no workspaces array");
  }
  const pins: { key: string; version: string }[] = [];
  for (const workspace of workspaces) {
    const manifestPath = `${String(workspace)}/package.json`;
    const manifest = asRecord(
      await Bun.file(new URL(manifestPath, repoRoot)).json(),
    );
    if (manifest === null) {
      throw new TypeError(`${manifestPath} is not a JSON object`);
    }
    for (const section of PINNED_SECTIONS) {
      for (const [name, version] of Object.entries(
        toStringRecord(manifest[section]),
      )) {
        if (PLAYWRIGHT_CLIENTS.has(name) && /^\d+\.\d+\.\d+$/.test(version)) {
          pins.push({ key: `${manifestPath}#${section}#${name}`, version });
        }
      }
    }
  }
  return pins;
}

const digest = (character: string): string => `sha256:${character.repeat(64)}`;
const commit = (character: string): string => character.repeat(40);

const state = (
  buildNumber: number,
  character: string,
): ReturnType<typeof parseCiImagePinState> =>
  parseCiImagePinState({
    schema: "ci-image-pin-state/v1",
    buildNumber,
    sourceCommit: buildNumber === 0 ? "bootstrap" : commit(character),
    sourceFingerprint: buildNumber === 0 ? "bootstrap" : digest(character),
    digest: digest(character),
  });

describe("CI image candidate schema", () => {
  test("accepts only the strict v1 shape", () => {
    expect(
      parseCiImageCandidate({
        schema: "ci-image-candidate/v1",
        image: "ci-playwright",
        buildNumber: 42,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("b"),
        digest: digest("c"),
      }),
    ).toEqual({
      schema: "ci-image-candidate/v1",
      image: "ci-playwright",
      buildNumber: 42,
      sourceCommit: commit("a"),
      sourceFingerprint: digest("b"),
      digest: digest("c"),
    });
  });

  test("rejects unknown fields and noncanonical identities", () => {
    expect(() =>
      parseCiImageCandidate({
        schema: "ci-image-candidate/v1",
        image: "ci-base",
        buildNumber: 1,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("b"),
        digest: digest("c"),
        extra: true,
      }),
    ).toThrow("unknown or missing fields");
    expect(() =>
      parseCiImageCandidate({
        schema: "ci-image-candidate/v1",
        image: "ci-base",
        buildNumber: 1,
        sourceCommit: "main",
        sourceFingerprint: digest("b"),
        digest: digest("c"),
      }),
    ).toThrow("full lowercase commit SHA");
    expect(() =>
      parseCiImageCandidate({
        schema: "unsupported",
        image: "ci-base",
        buildNumber: 1,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("b"),
        digest: digest("c"),
      }),
    ).toThrow("unsupported schema");
    expect(() =>
      parseCiImageCandidate({
        schema: "ci-image-candidate/v1",
        image: "ci-base",
        buildNumber: 0,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("b"),
        digest: digest("c"),
      }),
    ).toThrow("safe positive integer");
    expect(() =>
      parseCiImageCandidate({
        schema: "ci-image-candidate/v1",
        image: "ci-base",
        buildNumber: 1,
        sourceCommit: commit("a"),
        sourceFingerprint: "main",
        digest: digest("c"),
      }),
    ).toThrow("sourceFingerprint");
  });

  test("converts a candidate to the persisted pin state", () => {
    const candidate = parseCiImageCandidate({
      schema: "ci-image-candidate/v1",
      image: "ci-base",
      buildNumber: 42,
      sourceCommit: commit("a"),
      sourceFingerprint: digest("b"),
      digest: digest("c"),
    });
    expect(stateFromCandidate(candidate)).toEqual({
      schema: "ci-image-pin-state/v1",
      buildNumber: 42,
      sourceCommit: commit("a"),
      sourceFingerprint: digest("b"),
      digest: digest("c"),
    });
  });
});

describe("CI image pin arbitration", () => {
  test("selects the highest build number", () => {
    expect(
      newestPinState([state(5, "a"), state(8, "b"), state(7, "c")]),
    ).toEqual(state(8, "b"));
  });

  test("accepts an idempotent equal-build state", () => {
    const current = state(8, "b");
    expect(newestPinState([current, state(8, "b")])).toEqual(current);
  });

  test("fails on equal-build divergent content", () => {
    expect(() => newestPinState([state(8, "a"), state(8, "b")])).toThrow(
      "Conflicting CI image pin states",
    );
  });

  test("rejects a higher-build candidate from a superseded image source", () => {
    const currentFingerprint = digest("b");
    const lateOldSourceBuild = state(99, "a");
    expect(
      isCurrentSourceCandidate(lateOldSourceBuild, currentFingerprint),
    ).toBe(false);
    expect(isCurrentSourceCandidate(state(42, "b"), currentFingerprint)).toBe(
      true,
    );
  });

  test("accepts a coherent bootstrap state only", () => {
    expect(state(0, "a").sourceCommit).toBe("bootstrap");
    expect(() =>
      parseCiImagePinState({
        schema: "ci-image-pin-state/v1",
        buildNumber: 0,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("a"),
        digest: digest("a"),
      }),
    ).toThrow("bootstrap pin state");
  });

  test("rejects malformed pin state fields", () => {
    expect(() => parseCiImagePinState(null)).toThrow("must be an object");
    expect(() =>
      parseCiImagePinState({
        schema: "unsupported",
        buildNumber: 1,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("a"),
        digest: digest("a"),
      }),
    ).toThrow("unsupported schema");
    expect(() =>
      parseCiImagePinState({
        schema: "ci-image-pin-state/v1",
        buildNumber: 1,
        sourceCommit: commit("a"),
        sourceFingerprint: digest("a"),
        digest: "latest",
      }),
    ).toThrow("canonical sha256 digest");
  });

  test("requires at least one state", () => {
    expect(() => newestPinState([])).toThrow(
      "At least one CI image pin state is required",
    );
  });

  test("validates and serializes the digest sidecar", () => {
    const current = state(8, "b");
    expect(() =>
      verifyDigestFile(`${current.digest}\n`, current),
    ).not.toThrow();
    expect(() => verifyDigestFile(`${digest("c")}\n`, current)).toThrow(
      "disagree",
    );
    expect(() => verifyDigestFile("latest\n", current)).toThrow(
      "canonical sha256 digest",
    );
    expect(serializedState(current)).toBe(
      `${JSON.stringify(current, null, 2)}\n`,
    );
  });
});

describe("CI image runtime promotion", () => {
  const repository = "docker.io/shepherdjerred/ci-base";
  const pinnedDigest = digest("a");
  const candidateDigest = digest("b");

  test("skips a distinct manifest with identical runtime content", async () => {
    const inspected: string[] = [];
    const outcome = await classifyCiImageRuntimePromotion(
      { repository, pinnedDigest, candidateDigest },
      async (image) => {
        inspected.push(image);
        return "same-runtime-content";
      },
    );

    expect(outcome).toBe("content-unchanged");
    expect(inspected).toEqual([
      `${repository}@${candidateDigest}`,
      `${repository}@${pinnedDigest}`,
    ]);
  });

  test("promotes when the runtime identity changes", async () => {
    const outcome = await classifyCiImageRuntimePromotion(
      { repository, pinnedDigest, candidateDigest },
      async (image) =>
        image === `${repository}@${candidateDigest}`
          ? "candidate-runtime-content"
          : "pinned-runtime-content",
    );

    expect(outcome).toBe("bumped");
  });

  test("promotes a verified candidate when the existing pin is unavailable", async () => {
    const outcome = await classifyCiImageRuntimePromotion(
      { repository, pinnedDigest, candidateDigest },
      async (image) => {
        if (image === `${repository}@${candidateDigest}`) {
          return "candidate-runtime-content";
        }
        return;
      },
    );

    expect(outcome).toBe("pin-unresolvable-bumped");
  });

  test("fails when the candidate cannot be fingerprinted", async () => {
    const unavailableFingerprints = new Map<string, string>();
    await expect(
      classifyCiImageRuntimePromotion(
        { repository, pinnedDigest, candidateDigest },
        async () => unavailableFingerprints.get("candidate"),
      ),
    ).rejects.toThrow(
      `Could not fingerprint CI image candidate ${repository}@${candidateDigest}`,
    );
  });
});

const futureVersion = "1.63.0";
const futureDockerfile = [
  "FROM oven/bun:1.4.0@sha256:" + "a".repeat(64) + " AS bun",
  "",
  "# renovate: datasource=docker depName=mcr.microsoft.com/playwright",
  `FROM mcr.microsoft.com/playwright:v${futureVersion}-noble@sha256:${"b".repeat(64)}`,
  "",
].join("\n");

describe("Playwright candidate promotion", () => {
  test("derives the package version from a future immutable image source", () => {
    expect(playwrightVersionFromDockerfile(futureDockerfile)).toBe(
      futureVersion,
    );
    expect(() =>
      playwrightVersionFromDockerfile(
        futureDockerfile.replace(
          `playwright:v${futureVersion}-noble@sha256:`,
          `playwright:v${futureVersion}-noble@latest:`,
        ),
      ),
    ).toThrow("exactly one immutable official Playwright noble image");
    expect(() =>
      playwrightVersionFromDockerfile(`${futureDockerfile}${futureDockerfile}`),
    ).toThrow("exactly one immutable official Playwright noble image");
  });

  test("rewrites every coupled package to the candidate image version", () => {
    for (const target of PLAYWRIGHT_PACKAGE_TARGETS) {
      const section = target.section;
      const source = `${JSON.stringify(
        {
          name: "fixture",
          [section]: { [target.dependency]: "1.62.0" },
        },
        null,
        2,
      )}\n`;
      const updated = rewritePlaywrightPackage(source, target, futureVersion);
      expect(playwrightPackageVersion(updated, target)).toBe(futureVersion);
      expect(updated).toContain(`"${target.dependency}": "${futureVersion}"`);
      expect(rewritePlaywrightPackage(updated, target, futureVersion)).toBe(
        updated,
      );
    }
  });

  test("rejects malformed active versions and missing package declarations", () => {
    expect(parsePlaywrightVersionFile(`${futureVersion}\n`)).toBe(
      futureVersion,
    );
    expect(() => parsePlaywrightVersionFile(`v${futureVersion}\n`)).toThrow(
      "canonical semver line",
    );
    expect(() => parsePlaywrightVersionFile(futureVersion)).toThrow(
      "canonical semver line",
    );
    const target = PLAYWRIGHT_PACKAGE_TARGETS[0];
    expect(target).toBeDefined();
    if (target === undefined) {
      throw new Error("Playwright package target fixture is missing");
    }
    expect(() =>
      rewritePlaywrightPackage(
        '{\n  "dependencies": {}\n}\n',
        target,
        futureVersion,
      ),
    ).toThrow("missing dependencies.playwright");
  });

  test("covers every exact Playwright pin in the workspace at the image version", async () => {
    // A hand-maintained target list drifted twice (v1.62.1, v1.63.0), each
    // time leaving a package on the old client and splitting `Page` types.
    // Derive the expectation from the workspace itself so a new pin fails here.
    const repoRoot = new URL("../../../", import.meta.url);
    const activeVersion = parsePlaywrightVersionFile(
      await Bun.file(new URL(PLAYWRIGHT_VERSION_FILE, repoRoot)).text(),
    );
    const pins = await exactPlaywrightPins(repoRoot);
    const registered = PLAYWRIGHT_PACKAGE_TARGETS.map(
      (target) => `${target.path}#${target.section}#${target.dependency}`,
    );
    expect(pins.map((pin) => pin.key).toSorted()).toEqual(
      registered.toSorted(),
    );
    for (const pin of pins) {
      expect(`${pin.key}@${pin.version}`).toBe(`${pin.key}@${activeVersion}`);
    }
  });

  test("stages the complete atomic package and image promotion", () => {
    expect(ciImagePromotionFiles("ci-playwright")).toEqual([
      "ci/ci-playwright/DIGEST",
      "ci/ci-playwright/STATE.json",
      "ci/ci-playwright/PACKAGE_VERSION",
      "packages/arcade/packages/backend/package.json",
      "packages/monarch/package.json",
      "packages/toolkit/package.json",
      "packages/sjer.red/package.json",
      "packages/scout-for-lol/packages/design-audit/package.json",
      "packages/alert-dashboard/package.json",
      "packages/tracker/package.json",
      "packages/tasknotes-web/package.json",
      "packages/delivery/package.json",
      "packages/media/package.json",
      "packages/artifacts/package.json",
      "packages/orange/package.json",
      "packages/scout-for-lol/packages/design-system/package.json",
      "packages/scout-for-lol/packages/app/package.json",
      "packages/console-ui/package.json",
      "packages/console-audit/package.json",
      "packages/test-engine/package.json",
      "packages/alert-dashboard/package.json",
      "packages/analytics/package.json",
      "packages/antispam/package.json",
      "packages/artifacts/package.json",
      "packages/browser-feedback/package.json",
      "packages/charts/package.json",
      "packages/ci-cache/package.json",
      "packages/console-client/package.json",
      "packages/delivery/package.json",
      "packages/errors/package.json",
      "packages/experiments/package.json",
      "packages/feeds/package.json",
      "packages/finance/package.json",
      "packages/flags/package.json",
      "packages/golink/package.json",
      "packages/incidents/package.json",
      "packages/mail/package.json",
      "packages/orange/package.json",
      "packages/security/package.json",
      "packages/storm-livemap/package.json",
      "packages/storm-theme/package.json",
      "packages/streambot/package.json",
      "packages/support/package.json",
      "packages/tracker/package.json",
      "bun.lock",
    ]);
    expect(ciImagePromotionFiles("ci-base")).toEqual([
      "ci/ci-image/DIGEST",
      "ci/ci-image/STATE.json",
    ]);
    expect(ciImagePromotionFiles("windows-cross-compiler-winui")).toEqual([
      "packages/windows-cross-compiler/images/windows-cross-compiler-winui/DIGEST",
      "packages/windows-cross-compiler/images/windows-cross-compiler-winui/STATE.json",
    ]);
  });

  test("coordinates its nested lockfile install with cache collection", async () => {
    const source = await Bun.file(
      new URL("update-ci-image-pin.ts", import.meta.url),
    ).text();

    expect(source).toContain(
      'await run([BUN_INSTALL_WRAPPER, "--lockfile-only"]',
    );
    expect(source).not.toContain('await run(["bun", "install"');
  });
});

describe("Playwright candidate promotion guardrails", () => {
  test("funnels every no-promotion exit through finalizeSkippedPromotion", async () => {
    const source = await Bun.file(
      new URL("update-ci-image-pin.ts", import.meta.url),
    ).text();

    // The single skip path retires any stale PR and re-verifies the main pin.
    const helperStart = source.indexOf(
      "async function finalizeSkippedPromotion(",
    );
    expect(helperStart).toBeGreaterThan(-1);
    const helperBody = source.slice(
      helperStart,
      source.indexOf("\n}\n", helperStart),
    );
    expect(helperBody).toContain("skipping pin promotion");
    expect(helperBody).toContain("await retireStalePromotion(");
    expect(helperBody).toContain("await assertMainPinUnchanged(");

    // All three no-promotion exits against a main pin — digest-equal,
    // older-than-pin, and content-unchanged — route through the one funnel with
    // a distinct reason. The runtime gate reaches it through its skip callback.
    const calls = source.match(/await finalizeSkippedPromotion\(/g) ?? [];
    expect(calls).toHaveLength(2);
    expect(source).toContain(
      'reason: "candidate has no runtime digest change"',
    );
    expect(source).toContain(
      'reason: "candidate is older than the committed pin"',
    );
    expect(source).toMatch(
      /skip: async \(reason\) =>\s+finalizeSkippedPromotion\(\{/,
    );
    const runtimeGate = await Bun.file(
      new URL("update-ci-image-pin-runtime.ts", import.meta.url),
    ).text();
    expect(runtimeGate).toContain(
      'await options.skip("candidate runtime content is unchanged")',
    );

    // promote() never invokes retirement or the recheck inline — only via the
    // funnel — so no exit path can bypass either guarantee.
    const promoteBody = source.slice(source.indexOf("async function promote("));
    expect(promoteBody).not.toContain("await retireStalePromotion(");
    expect(promoteBody).not.toContain("await assertMainPinUnchanged(");
  });

  test("dry-run reports the decision without cloning or retiring", async () => {
    const source = await Bun.file(
      new URL("update-ci-image-pin.ts", import.meta.url),
    ).text();

    const dryRunIndex = source.indexOf("if (dryRun) {");
    const cloneIndex = source.indexOf('"git", "clone"');
    expect(dryRunIndex).toBeGreaterThan(-1);
    expect(cloneIndex).toBeGreaterThan(dryRunIndex);
    const dryRunBlock = source.slice(dryRunIndex, cloneIndex);
    expect(dryRunBlock).not.toContain("finalizeSkippedPromotion");
    expect(dryRunBlock).not.toContain("retireStalePromotion");
    expect(dryRunBlock).toContain("dryRunReport(");
    expect(source).toContain("DRYRUN: would promote");
  });

  test("the retirement helper closes the stale PR and deletes its branch", async () => {
    const github = await Bun.file(
      new URL("update-ci-image-pin-github.ts", import.meta.url),
    ).text();
    const helperStart = github.indexOf(
      "export async function retireStalePromotion(",
    );
    expect(helperStart).toBeGreaterThan(-1);
    const helperBody = github.slice(
      helperStart,
      github.indexOf("\n}\n", helperStart),
    );
    expect(helperBody).toContain('"close"');
    expect(helperBody).toContain('"--delete"');
  });

  test("the main-pin guard re-fetches main and fails transiently on a move", async () => {
    const source = await Bun.file(
      new URL("update-ci-image-pin.ts", import.meta.url),
    ).text();
    const helperStart = source.indexOf(
      "async function assertMainPinUnchanged(",
    );
    expect(helperStart).toBeGreaterThan(-1);
    const helperBody = source.slice(
      helperStart,
      source.indexOf("\n}\n", helperStart),
    );
    expect(helperBody).toContain('"fetch", "origin", "main"');
    expect(helperBody).toContain("throw new TransientError(");
  });
});

describe("local promotion decision", () => {
  test("promotes the first pin when main has none", () => {
    expect(localPromotionDecision(undefined, state(1, "a"))).toBe("promote");
  });

  test("promotes a newer build with a new digest", () => {
    expect(localPromotionDecision(state(5, "a"), state(6, "b"))).toBe(
      "promote",
    );
  });

  test("skips a candidate whose digest is already pinned", () => {
    expect(localPromotionDecision(state(5, "a"), state(6, "a"))).toBe(
      "no-digest-change",
    );
  });

  test("refuses to replace a newer pin", () => {
    expect(localPromotionDecision(state(7, "a"), state(6, "b"))).toBe(
      "older-than-pin",
    );
  });
});

function runGitSync(command: readonly string[]): GitCommandOutput {
  const result = Bun.spawnSync([...command], { windowsHide: true });
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("main-side source fingerprint", () => {
  test("reads sources with checkout conversions so CRLF files match the build", async () => {
    const repository = await mkdtemp(path.join(tmpdir(), "ci-image-pin-eol-"));
    const git = (...args: string[]): void => {
      const result = Bun.spawnSync(["git", "-C", repository, ...args], {
        windowsHide: true,
      });
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.toString());
      }
    };
    try {
      git("init", "--quiet");
      await Bun.write(
        path.join(repository, ".gitattributes"),
        "*.targets text eol=crlf\n",
      );
      await Bun.write(path.join(repository, "a.targets"), "one\ntwo\n");
      git("add", ".");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "-m",
        "x",
      );
      await rm(path.join(repository, "a.targets"));
      git("checkout", "--", "a.targets");

      const checkedOut = new Uint8Array(
        await Bun.file(path.join(repository, "a.targets")).arrayBuffer(),
      );
      const fromCommand = Bun.spawnSync(
        [...checkedOutSourceCommand(repository, "HEAD", "a.targets")],
        { windowsHide: true },
      ).stdout;
      expect(new TextDecoder().decode(checkedOut)).toBe("one\r\ntwo\r\n");
      expect(new TextDecoder().decode(fromCommand)).toBe("one\r\ntwo\r\n");
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });

  test("treats git cat-file exit 128 for deleted or moved source files on main as superseded", async () => {
    const repository = await mkdtemp(
      path.join(tmpdir(), "ci-image-pin-deleted-"),
    );
    const git = (...args: string[]): void => {
      const result = runGitSync(["git", "-C", repository, ...args]);
      if (result.exitCode !== 0) {
        throw new Error(result.stderr);
      }
    };
    const definition = {
      name: "ci-base" as const,
      repository: "docker.io/shepherdjerred/ci-base",
      dockerfile: "ci/ci-image/Dockerfile",
      digestFile: "ci/ci-image/DIGEST",
      stateFile: "ci/ci-image/STATE.json",
      branch: "chore/ci-base-pin-pending",
      sourceFiles: ["Dockerfile", "android-sdk.sh"],
    };
    try {
      git("init", "--quiet");
      await Bun.write(path.join(repository, "Dockerfile"), "FROM scratch\n");
      await Bun.write(path.join(repository, "android-sdk.sh"), "#!/bin/sh\n");
      git("add", ".");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "-m",
        "initial",
      );

      const initialFingerprint = await sourceFingerprintAtRevisionWith(
        repository,
        definition,
        "HEAD",
        async (command) => runGitSync(command),
      );
      expect(initialFingerprint).toMatch(/^sha256:[\da-f]{64}$/);

      // Delete an input file on main (pipeline #32395 android-sdk.sh failure).
      await rm(path.join(repository, "android-sdk.sh"));
      git("add", "-A");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "-m",
        "remove android-sdk.sh",
      );
      expect(
        await sourceFingerprintAtRevisionWith(
          repository,
          definition,
          "HEAD",
          async (command) => runGitSync(command),
        ),
      ).toBeUndefined();

      // Moving/renaming an input file also exits 128 on the old path.
      await Bun.write(
        path.join(repository, "android-sdk-v2.sh"),
        "#!/bin/sh\n",
      );
      git("add", "-A");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "-m",
        "move android-sdk.sh",
      );
      expect(
        await sourceFingerprintAtRevisionWith(
          repository,
          definition,
          "HEAD",
          async (command) => runGitSync(command),
        ),
      ).toBeUndefined();

      // A missing revision itself still fails loudly rather than reading superseded.
      await expect(
        sourceFingerprintAtRevisionWith(
          repository,
          definition,
          "refs/heads/does-not-exist",
          async (command) => runGitSync(command),
        ),
      ).rejects.toThrow("Could not resolve revision");

      expect(
        isMissingGitPathResult({
          exitCode: 128,
          stderr:
            "fatal: path 'ci/scripts/android-sdk.sh' does not exist in 'origin/main'\n",
        }),
      ).toBe(true);
      expect(
        isMissingGitPathResult({
          exitCode: 128,
          stderr:
            "fatal: path 'ci/scripts/android-sdk.sh' exists on disk, but not in 'origin/main'\n",
        }),
      ).toBe(true);
      expect(
        isMissingGitPathResult({
          exitCode: 128,
          stderr: "fatal: not a git repository\n",
        }),
      ).toBe(false);
      expect(
        isMissingGitPathResult({
          exitCode: 1,
          stderr:
            "fatal: path 'ci/scripts/android-sdk.sh' does not exist in 'origin/main'\n",
        }),
      ).toBe(false);
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });
});

const pendingRepository = "ghcr.io/example/image";
const pendingReader =
  (fingerprints: Record<string, string>) =>
  async (image: string): Promise<string | undefined> =>
    fingerprints[image.split("@")[1] ?? ""];

describe("pending first pin", () => {
  test("keeps a pending first pin whose runtime matches the rebuild", async () => {
    await expect(
      pendingFirstPinCoversCandidate(
        pendingRepository,
        state(5, "a"),
        state(6, "b"),
        pendingReader({ [digest("a")]: "same", [digest("b")]: "same" }),
      ),
    ).resolves.toBe(true);
  });

  test("replaces a pending first pin when the runtime changed", async () => {
    await expect(
      pendingFirstPinCoversCandidate(
        pendingRepository,
        state(5, "a"),
        state(6, "b"),
        pendingReader({ [digest("a")]: "old", [digest("b")]: "new" }),
      ),
    ).resolves.toBe(false);
  });

  test("promotes when there is no pending first pin", async () => {
    await expect(
      pendingFirstPinCoversCandidate(
        pendingRepository,
        undefined,
        state(6, "b"),
        pendingReader({}),
      ),
    ).resolves.toBe(false);
  });
});

describe("promotion outcome", () => {
  const candidate = parseCiImageCandidate({
    schema: "ci-image-candidate/v1",
    image: "ci-base",
    buildNumber: 7,
    sourceCommit: "a".repeat(40),
    sourceFingerprint: `sha256:${"b".repeat(64)}`,
    digest: `sha256:${"c".repeat(64)}`,
  });

  test("round-trips the decision recorded for one candidate", () => {
    const outcome = promotionOutcome(candidate, false, "dry run");
    expect(parseCiImagePromotionOutcome(structuredClone(outcome))).toEqual({
      schema: "ci-image-promotion-outcome/v1",
      image: "ci-base",
      digest: candidate.digest,
      promoted: false,
      reason: "dry run",
    });
  });

  test.each([
    [{ extra: true }, "unknown or missing fields"],
    [{ promoted: "yes" }, "promoted must be a boolean"],
    [{ reason: "" }, "reason must be a non-empty string"],
    [{ image: "unknown-image" }, "unknown-image"],
    [{ digest: "sha256:short" }, "canonical sha256 digest"],
    [{ schema: "ci-image-promotion-outcome/v0" }, "unsupported schema"],
  ])("refuses a malformed outcome %#", (change, reason) => {
    expect(() =>
      parseCiImagePromotionOutcome({
        ...promotionOutcome(candidate, true, "promoted"),
        ...change,
      }),
    ).toThrow(reason);
  });

  test("a promotion carrying another pending pin or deferred late does not promote this candidate", () => {
    const carried = stateFromCandidate(candidate);
    expect(carriedPromotionOutcome(candidate, carried).promoted).toBe(true);
    expect(carriedPromotionOutcome(candidate, undefined)).toEqual(
      promotionOutcome(
        candidate,
        false,
        "a ready promotion is already pending",
      ),
    );
    expect(
      carriedPromotionOutcome(candidate, {
        ...carried,
        buildNumber: 8,
        digest: `sha256:${"d".repeat(64)}`,
      }),
    ).toEqual(
      promotionOutcome(candidate, false, "a newer pending promotion is kept"),
    );
  });

  test("the pin step writes its outcome for the registration step", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ci-image-outcome-"));
    try {
      const candidatePath = path.join(directory, "candidate.json");
      const outcomePath = path.join(directory, "promotion.json");
      await Bun.write(candidatePath, JSON.stringify(candidate));
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-install",
          "ci/scripts/images/update-ci-image-pin.ts",
          "--candidate",
          candidatePath,
          "--outcome-out",
          outcomePath,
          "--dry-run",
        ],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      const [stderr, exit] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exit, stderr).toBe(0);
      expect(
        parseCiImagePromotionOutcome(await Bun.file(outcomePath).json()),
      ).toEqual(promotionOutcome(candidate, false, "dry run"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("every ci-playwright promotion writes files the browser lane's pull-request exception selects", () => {
  // The Woodpecker `playwright-e2e` lane runs on pull requests that change
  // `ci/ci-playwright/**` (lanes/playwright.ts `pullRequestInclude`), which is
  // how a promotion is exercised before it auto-merges.
  expect(
    ciImagePromotionFiles("ci-playwright").filter((file) =>
      file.startsWith("ci/ci-playwright/"),
    ).length,
  ).toBeGreaterThanOrEqual(2);
});
