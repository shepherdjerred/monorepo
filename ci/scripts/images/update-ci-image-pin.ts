#!/usr/bin/env bun

import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { setupGitAuth } from "../../../scripts/lib/github-auth.ts";
import { run, runAllowExit, tmpBase } from "../../../scripts/lib/run.ts";
import { TransientError } from "../../../scripts/lib/transient-error.ts";
import { runMain } from "../../../scripts/lib/transient.ts";
import {
  readMaintenancePr,
  assertDraftUnchanged,
} from "../../../scripts/lib/maintenance-pr.ts";
import {
  ciImageDefinition,
  ciImageSourceFingerprint,
  type CiImageDefinition,
} from "./build-ci-image-core.ts";
import {
  carriedPromotionOutcome,
  promotionOutcome,
  type CiImagePromotionOutcome,
} from "./ci-image-promotion-outcome.ts";
import {
  checkedOutSourceCommand,
  ciImagePromotionFiles,
  isCurrentSourceCandidate,
  localPromotionDecision,
  newestPinState,
  requireMainPin,
  parseCiImageCandidate,
  parseCiImagePinState,
  playwrightVersionFromDockerfile,
  PLAYWRIGHT_PACKAGE_TARGETS,
  PLAYWRIGHT_VERSION_FILE,
  rewritePlaywrightPackage,
  serializedState,
  stateFromCandidate,
  verifyDigestFile,
  type CiImageCandidate,
  type CiImagePinState,
  type LocalPromotionDecision,
} from "./update-ci-image-pin-core.ts";
import { runtimeGateSkips } from "./update-ci-image-pin-runtime.ts";
import {
  MONOREPO_REPO,
  openOrUpdatePullRequest,
  retireStalePromotion,
  deferReadyPromotion,
} from "./update-ci-image-pin-github.ts";

const MONOREPO_WRITE_URL = `https://github.com/${MONOREPO_REPO}.git`;
const COMMIT_PATTERN = /^[\da-f]{40}$/;
const BUN_INSTALL_WRAPPER = fileURLToPath(
  new URL("../bun-install.sh", import.meta.url),
);

async function readStateFile(path: string): Promise<CiImagePinState> {
  return parseCiImagePinState(await Bun.file(path).json());
}

function dryRunReport(
  definition: CiImageDefinition,
  candidate: CiImageCandidate,
  decision: LocalPromotionDecision,
): string {
  switch (decision) {
    case "no-digest-change":
      return `${definition.name} candidate has no runtime digest change`;
    case "older-than-pin":
      return `${definition.name} candidate is older than the committed pin`;
    case "promote":
      return `DRYRUN: would promote ${definition.name} build ${candidate.buildNumber.toString()} at ${candidate.digest}`;
  }
}

/** A new image has no pin until its first promotion merges. */
async function readPinIfPresent(
  stateFile: string,
  digestFile: string,
): Promise<CiImagePinState | undefined> {
  const [hasState, hasDigest] = await Promise.all([
    Bun.file(stateFile).exists(),
    Bun.file(digestFile).exists(),
  ]);
  if (!hasState && !hasDigest) {
    return undefined;
  }
  const state = await readStateFile(stateFile);
  verifyDigestFile(await Bun.file(digestFile).text(), state);
  return state;
}

async function pendingState(
  cloneDir: string,
  definition: CiImageDefinition,
): Promise<
  { readonly sha: string; readonly state: CiImagePinState } | undefined
> {
  const revision = `refs/remotes/origin/${definition.branch}`;
  const result = await runAllowExit(
    ["git", "-C", cloneDir, "rev-parse", "--verify", "--quiet", revision],
    { capture: true },
  );
  if (result.exitCode === 1) {
    return undefined;
  }
  if (result.exitCode !== 0) {
    throw new Error(`Could not inspect pending branch ${definition.branch}`);
  }
  const sha = result.stdout.trim();
  if (!COMMIT_PATTERN.test(sha)) {
    throw new Error(`Pending branch ${definition.branch} has an invalid SHA`);
  }
  const [stateResult, digestResult] = await Promise.all([
    run(
      ["git", "-C", cloneDir, "show", `${revision}:${definition.stateFile}`],
      {
        capture: true,
      },
    ),
    run(
      ["git", "-C", cloneDir, "show", `${revision}:${definition.digestFile}`],
      { capture: true },
    ),
  ]);
  const state = parseCiImagePinState(JSON.parse(stateResult.stdout));
  verifyDigestFile(digestResult.stdout, state);
  return { sha, state };
}

async function pinStateAtRevision(
  cloneDir: string,
  revision: string,
  definition: CiImageDefinition,
  env: Record<string, string>,
): Promise<CiImagePinState> {
  const [stateResult, digestResult] = await Promise.all([
    run(
      ["git", "-C", cloneDir, "show", `${revision}:${definition.stateFile}`],
      {
        env,
        capture: true,
      },
    ),
    run(
      ["git", "-C", cloneDir, "show", `${revision}:${definition.digestFile}`],
      { env, capture: true },
    ),
  ]);
  const state = parseCiImagePinState(JSON.parse(stateResult.stdout));
  verifyDigestFile(digestResult.stdout, state);
  return state;
}

/**
 * Guard the "content-unchanged" skip against a race: the auto-merge-enabled
 * pending PR (or any other pin update) can merge into main after `mainState`
 * was read, which would leave the runtime comparison — and thus the decision to
 * skip promotion — measured against a now-obsolete pin, stranding CI on the
 * wrong configuration. Re-fetch origin/main and, if the pin moved, fail
 * transiently so the retry anchor re-runs the job and re-compares the candidate
 * against the current pin.
 */
async function assertMainPinUnchanged(options: {
  readonly cloneDir: string;
  readonly definition: CiImageDefinition;
  readonly comparedAgainst: CiImagePinState;
  readonly env: Record<string, string>;
}): Promise<void> {
  const { cloneDir, definition, comparedAgainst, env } = options;
  await run(["git", "-C", cloneDir, "fetch", "origin", "main"], { env });
  const current = await pinStateAtRevision(
    cloneDir,
    "origin/main",
    definition,
    env,
  );
  if (current.digest !== comparedAgainst.digest) {
    throw new TransientError(
      `${definition.name} main pin moved from ${comparedAgainst.digest} to ${current.digest} during evaluation; retrying to re-compare the candidate against the current pin`,
    );
  }
}

/**
 * The single exit for every "no promotion warranted" decision. Whatever check
 * decided to skip (digest-equal, older-than-pin, or content-unchanged), this
 * neutralizes any still-open auto-merge promotion PR so it cannot land an
 * obsolete digest, then re-verifies that main's pin did not move underneath the
 * decision. Routing all skips through here keeps the two guarantees in lockstep
 * and prevents a new skip path from silently bypassing either one.
 */
async function finalizeSkippedPromotion(options: {
  readonly cloneDir: string;
  readonly definition: CiImageDefinition;
  readonly pending:
    | { readonly sha: string; readonly state: CiImagePinState }
    | undefined;
  readonly mainState: CiImagePinState;
  readonly reason: string;
  readonly env: Record<string, string>;
}): Promise<void> {
  const { cloneDir, definition, pending, mainState, reason, env } = options;
  console.log(`${definition.name} ${reason}; skipping pin promotion`);
  if (pending !== undefined) {
    await retireStalePromotion({ cloneDir, definition, env });
  }
  await assertMainPinUnchanged({
    cloneDir,
    definition,
    comparedAgainst: mainState,
    env,
  });
}

async function preparePlaywrightPromotion(
  cloneDir: string,
  definition: CiImageDefinition,
  state: CiImagePinState,
  env: Record<string, string>,
): Promise<void> {
  if (definition.name !== "ci-playwright") {
    return;
  }
  const dockerfile = await run(
    [
      "git",
      "-C",
      cloneDir,
      "show",
      `${state.sourceCommit}:${definition.dockerfile}`,
    ],
    { env, capture: true },
  );
  const version = playwrightVersionFromDockerfile(dockerfile.stdout);
  let packageChanged = false;
  for (const target of PLAYWRIGHT_PACKAGE_TARGETS) {
    const path = `${cloneDir}/${target.path}`;
    const source = await Bun.file(path).text();
    const updated = rewritePlaywrightPackage(source, target, version);
    if (updated !== source) {
      packageChanged = true;
      await Bun.write(path, updated);
    }
  }
  const versionPath = `${cloneDir}/${PLAYWRIGHT_VERSION_FILE}`;
  const activeVersion = await Bun.file(versionPath).text();
  if (activeVersion !== `${version}\n`) {
    await Bun.write(versionPath, `${version}\n`);
  }
  if (packageChanged) {
    await run([BUN_INSTALL_WRAPPER, "--lockfile-only"], {
      cwd: cloneDir,
      env: { ...env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" },
    });
  }
}

async function sourceFingerprintAtRevision(
  cloneDir: string,
  definition: CiImageDefinition,
  revision: string,
  env: Record<string, string>,
): Promise<string> {
  const fingerprint = await ciImageSourceFingerprint(
    definition,
    async (path) => {
      const source = await run(
        [...checkedOutSourceCommand(cloneDir, revision, path)],
        { env, capture: true, echoCapturedStdout: false },
      );
      return new TextEncoder().encode(source.stdout);
    },
  );
  return `sha256:${fingerprint}`;
}

async function promote(
  candidatePath: string,
  dryRun: boolean,
): Promise<CiImagePromotionOutcome> {
  const candidate = parseCiImageCandidate(await Bun.file(candidatePath).json());
  const declined = (reason: string) =>
    promotionOutcome(candidate, false, reason);
  const definition = ciImageDefinition(candidate.image);
  const currentState = await readPinIfPresent(
    definition.stateFile,
    definition.digestFile,
  );
  const candidateState = stateFromCandidate(candidate);
  const decision = localPromotionDecision(currentState, candidateState);
  const noDigestChange = decision === "no-digest-change";
  const olderThanPin = decision === "older-than-pin";

  if (dryRun) {
    // Dry-run never clones or mutates remote state; report the decision only.
    console.log(dryRunReport(definition, candidate, decision));
    return declined("dry run");
  }

  const root = new URL("../../..", import.meta.url).pathname;
  const auth = await setupGitAuth(root);
  const cloneDir = `${tmpBase()}/monorepo-${definition.name}-pin-${Date.now().toString()}`;
  try {
    const openPr = await readMaintenancePr(definition.branch, auth.env);
    if (await deferReadyPromotion(openPr, auth.env))
      return declined("a ready promotion is already pending");
    assertDraftUnchanged(openPr);
    await run(["git", "clone", MONOREPO_WRITE_URL, cloneDir], {
      env: auth.env,
    });
    await run(["git", "-C", cloneDir, "config", "user.email", "ci@sjer.red"], {
      env: auth.env,
    });
    await run(["git", "-C", cloneDir, "config", "user.name", "CI Bot"], {
      env: auth.env,
    });
    const mainState = await readPinIfPresent(
      `${cloneDir}/${definition.stateFile}`,
      `${cloneDir}/${definition.digestFile}`,
    );
    const pending = await pendingState(cloneDir, definition);

    // Every "no promotion" exit routes through finalizeSkippedPromotion so a
    // stale auto-merge PR can never land after the build declined to promote,
    // and a mid-run main pin move is always caught — no skip path can bypass
    // either guarantee.
    if (noDigestChange) {
      await finalizeSkippedPromotion({
        cloneDir,
        definition,
        pending,
        mainState: requireMainPin(mainState, definition),
        reason: "candidate has no runtime digest change",
        env: auth.env,
      });
      return declined("candidate has no runtime digest change");
    }
    if (olderThanPin) {
      await finalizeSkippedPromotion({
        cloneDir,
        definition,
        pending,
        mainState: requireMainPin(mainState, definition),
        reason: "candidate is older than the committed pin",
        env: auth.env,
      });
      return declined("candidate is older than the committed pin");
    }

    const mainSourceFingerprint = await sourceFingerprintAtRevision(
      cloneDir,
      definition,
      "origin/main",
      auth.env,
    );
    if (!isCurrentSourceCandidate(candidateState, mainSourceFingerprint)) {
      // A superseded-source candidate establishes nothing about the current
      // pin's currency, so it must not retire a possibly-legitimate pending
      // promotion; leave any pending PR untouched.
      console.log(
        `${definition.name} candidate source is superseded by current main`,
      );
      return declined("candidate source is superseded by current main");
    }
    const currentPending =
      pending !== undefined &&
      isCurrentSourceCandidate(pending.state, mainSourceFingerprint)
        ? pending
        : undefined;
    const currentStatesBeforeCandidate = [
      ...(mainState !== undefined &&
      isCurrentSourceCandidate(mainState, mainSourceFingerprint)
        ? [mainState]
        : []),
      ...(currentPending === undefined ? [] : [currentPending.state]),
    ];
    const selected = newestPinState([
      ...currentStatesBeforeCandidate,
      candidateState,
    ]);
    const selectedBeforeCandidate =
      currentStatesBeforeCandidate.length === 0
        ? undefined
        : newestPinState(currentStatesBeforeCandidate);
    const promoted =
      selectedBeforeCandidate?.digest === selected.digest
        ? selectedBeforeCandidate
        : selected;

    if (
      await runtimeGateSkips({
        definition,
        currentPendingState: currentPending?.state,
        mainState,
        promoted,
        env: auth.env,
        skip: async (reason) =>
          finalizeSkippedPromotion({
            cloneDir,
            definition,
            pending,
            mainState: requireMainPin(mainState, definition),
            reason,
            env: auth.env,
          }),
      })
    ) {
      return declined("candidate adds no runtime change");
    }

    await run(
      [
        "git",
        "-C",
        cloneDir,
        "checkout",
        "-B",
        definition.branch,
        "origin/main",
      ],
      { env: auth.env },
    );
    await Bun.write(
      `${cloneDir}/${definition.digestFile}`,
      `${promoted.digest}\n`,
    );
    await Bun.write(
      `${cloneDir}/${definition.stateFile}`,
      serializedState(promoted),
    );
    await preparePlaywrightPromotion(cloneDir, definition, promoted, auth.env);
    await run(
      ["git", "-C", cloneDir, "add", ...ciImagePromotionFiles(definition.name)],
      { env: auth.env },
    );
    const diff = await runAllowExit(
      ["git", "-C", cloneDir, "diff", "--cached", "--quiet"],
      { env: auth.env },
    );
    if (diff.exitCode === 0) {
      console.log(`${definition.name} pin is already current`);
      return declined("pin is already current");
    }
    if (diff.exitCode !== 1) {
      throw new Error("Could not inspect staged CI image pin changes");
    }
    await run(
      [
        "git",
        "-C",
        cloneDir,
        "commit",
        "-m",
        `chore(ci): promote ${definition.name} build ${promoted.buildNumber.toString()}`,
        "-m",
        "Auto-Generated: ci-bot",
      ],
      { env: auth.env },
    );
    return carriedPromotionOutcome(
      candidate,
      await openOrUpdatePullRequest({
        cloneDir,
        definition,
        state: promoted,
        env: auth.env,
        expectedRemoteSha: pending?.sha,
      }),
    );
  } finally {
    await auth.cleanup();
    await rm(cloneDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const arguments_ = Bun.argv.slice(2);
  const dryRun = arguments_.includes("--dry-run");
  const values = arguments_.filter((value) => value !== "--dry-run");
  if (
    (values.length !== 2 && values.length !== 4) ||
    values[0] !== "--candidate" ||
    (values.length === 4 && values[2] !== "--outcome-out")
  ) {
    throw new Error(
      "Usage: update-ci-image-pin.ts --candidate <candidate.json> [--outcome-out <promotion.json>] [--dry-run]",
    );
  }
  const candidatePath = values[1];
  if (candidatePath === undefined || candidatePath === "") {
    throw new Error("--candidate requires a path");
  }
  const outcomePath = values[3];
  if (values.length === 4 && (outcomePath === undefined || outcomePath === ""))
    throw new Error("--outcome-out requires a path");
  const outcome = await promote(candidatePath, dryRun);
  console.log(
    `${outcome.image} ${outcome.promoted ? "promoted" : "not promoted"}: ${outcome.reason}`,
  );
  if (outcomePath !== undefined)
    await Bun.write(outcomePath, `${JSON.stringify(outcome, null, 2)}\n`);
}

if (import.meta.main) {
  await runMain(main);
}
