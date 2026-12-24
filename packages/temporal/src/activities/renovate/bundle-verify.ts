import { lstat } from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod/v4";
import type {
  RankedRenovateUpdate,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { rootInstallWithoutHooks } from "#activities/bot-clone.ts";
import { listDirtyRepoPaths } from "#activities/remediation/codex-pr-remediation-git.ts";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import {
  assertInstalledBunVersions,
  assertRankedBunIntegrity,
} from "./bundle-bun.ts";
import {
  actualPinFile,
  expectedPinFile,
  targetsByFile,
  verifiedPinTable,
} from "./bundle/pins.ts";
import {
  allowScopedSourcePath,
  candidateReservedPaths,
  dependencyFields,
  isSafeBundlePath,
} from "./bundle-policy.ts";
import {
  cleanIgnoredAgentArtifacts,
  needsBundleRegistryAccess,
  sandboxBundleVerification,
} from "./bundle-sandbox.ts";
import { bundleVerificationCommands } from "./bundle-verification-plan.ts";

const { posix } = nodePath;

export type BundleRepository = {
  readonly repoDir: string;
  readonly baseSha: string;
  readonly trackedPaths: ReadonlySet<string>;
  readonly commandRunner: GitCommandRunner;
};

export type ProposedBundleEvidence = {
  changedFiles: string[];
  demo: string;
  patch: string;
  diffSha256: string;
};

export type PreparedBundleEvidence = ProposedBundleEvidence & {
  verificationSummary: string;
};

type BundleVerificationInput = BundleRepository & {
  tempDir: string;
  candidates: readonly RankedRenovateUpdate[];
  reservedPaths: ReadonlySet<string>;
};

type ExpectedProposal = Pick<ProposedBundleEvidence, "patch" | "changedFiles">;
type VerificationMode =
  | { kind: "local"; sandbox: boolean }
  | { kind: "offline"; cacheDir: string; expected: ExpectedProposal };

async function readCommittedPinFile(
  repo: BundleRepository,
  file: string,
): Promise<string> {
  if (!isSafeBundlePath(file) || !repo.trackedPaths.has(file)) {
    throw new Error(`Untracked or invalid Renovate target path: ${file}`);
  }
  return repo.commandRunner(["git", "show", `${repo.baseSha}:${file}`], {
    cwd: repo.repoDir,
    trimStdout: false,
  });
}

export async function unrecognizedPin(
  candidate: RankedRenovateUpdate,
  repo: BundleRepository,
  committedFiles: Map<string, Promise<string>>,
): Promise<string | undefined> {
  for (const [file, fileTargets] of targetsByFile(candidate.targets)) {
    if (!repo.trackedPaths.has(file)) return file;
    let content = committedFiles.get(file);
    if (content === undefined) {
      content = readCommittedPinFile(repo, file);
      committedFiles.set(file, content);
    }
    if (expectedPinFile(file, await content, fileTargets) === undefined)
      return file;
  }
  return undefined;
}

const ManifestSchema = z.record(z.string(), z.unknown());

function declaresDependency(
  value: unknown,
  dependencies: ReadonlySet<string>,
): boolean {
  const record = ManifestSchema.safeParse(value);
  return (
    record.success &&
    Object.entries(record.data).some(
      ([key, child]) =>
        dependencies.has(key) || declaresDependency(child, dependencies),
    )
  );
}

async function allowedSourceRoots(
  repo: BundleRepository,
  targets: readonly RenovateTarget[],
  allowedFiles: ReadonlySet<string>,
): Promise<Set<string>> {
  const roots = new Set<string>();
  for (const file of allowedFiles) {
    const parent = posix.dirname(file);
    if (parent !== ".") roots.add(parent);
  }
  if (!targets.some((target) => target.manager === "npm")) return roots;

  // A shared package such as the ESLint config can require migrating its
  // existing workspace dependents as well as its own source.
  const dependencies = new Set(
    allowedFiles.has("package.json")
      ? targets.map((target) => target.packageName)
      : [],
  );
  const projects = await readWorkspaceManifests(repo);
  for (const [directory, manifest] of projects) {
    const name = manifest["name"];
    if (typeof name === "string" && roots.has(directory))
      dependencies.add(name);
  }
  includeDependentSourceRoots(projects, roots, dependencies);
  return roots;
}

async function readWorkspaceManifests(repo: BundleRepository) {
  const projects = new Map<string, Record<string, unknown>>();
  for (const file of repo.trackedPaths) {
    if (file.startsWith("packages/") && file.endsWith("/package.json")) {
      const manifest = ManifestSchema.parse(
        JSON.parse(await readCommittedPinFile(repo, file)),
      );
      projects.set(posix.dirname(file), manifest);
    }
  }
  return projects;
}

function includeDependentSourceRoots(
  projects: ReadonlyMap<string, Record<string, unknown>>,
  roots: Set<string>,
  dependencies: Set<string>,
): void {
  let addedProject: boolean;
  do {
    addedProject = false;
    for (const [directory, manifest] of projects) {
      if (
        roots.has(directory) ||
        !declaresDependency(dependencyFields(manifest), dependencies)
      )
        continue;
      roots.add(directory);
      addedProject = true;
      const name = manifest["name"];
      if (typeof name === "string") dependencies.add(name);
    }
  } while (addedProject);
}

async function assertExactTargets(
  repo: BundleRepository,
  targets: readonly RenovateTarget[],
  changedFiles: readonly string[],
): Promise<void> {
  const changed = new Set(changedFiles);
  for (const [file, fileTargets] of targetsByFile(targets)) {
    const before = await readCommittedPinFile(repo, file);
    const expected = expectedPinFile(file, before, fileTargets);
    if (expected === undefined || !changed.has(file)) {
      throw new Error(
        `Expected ranked pin changes could not be established in ${file}.`,
      );
    }
    const after = await Bun.file(`${repo.repoDir}/${file}`).text();
    if (expected !== actualPinFile(file, after)) {
      throw new Error(
        `The diff in ${file} does not match only the exact ranked pin changes.`,
      );
    }
  }
}

async function verifiedChangedFiles(
  repo: BundleRepository,
  allowedFiles: ReadonlySet<string>,
  sourceRoots: ReadonlySet<string>,
  reservedPaths: ReadonlySet<string>,
): Promise<string[]> {
  const modeSummary = await repo.commandRunner(
    ["git", "diff", "--summary", repo.baseSha],
    { cwd: repo.repoDir },
  );
  if (modeSummary.includes("mode change"))
    throw new Error("The dependency bundle changed a tracked file mode.");
  const changedFiles = await listDirtyRepoPaths(
    repo.repoDir,
    repo.commandRunner,
  );
  for (const file of changedFiles) {
    if (reservedPaths.has(file))
      throw new Error(`An open bundle already owns ${file}.`);
    if (
      !isSafeBundlePath(file) ||
      (!allowedFiles.has(file) && !allowScopedSourcePath(file, sourceRoots))
    ) {
      throw new Error(
        `The dependency bundle changed an unrelated path: ${file}`,
      );
    }
    const metadata = await lstat(`${repo.repoDir}/${file}`).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return null;
        throw error;
      },
    );
    if (metadata !== null && !metadata.isFile())
      throw new Error(`Unexpected file type in dependency bundle: ${file}`);
  }
  return changedFiles;
}

export const BUNDLE_DIFF_OPTIONS = [
  "--binary",
  "--full-index",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export async function readBundleDiff(
  repoDir: string,
  files: readonly string[],
  commandRunner: GitCommandRunner,
): Promise<string> {
  for (const file of files) {
    if (!isSafeBundlePath(file))
      throw new Error("Invalid path in verified bundle diff.");
    const tracked = await commandRunner(
      ["git", "--literal-pathspecs", "ls-files", "--", file],
      {
        cwd: repoDir,
      },
    );
    if (tracked === "")
      await commandRunner(
        ["git", "--literal-pathspecs", "add", "-N", "--", file],
        { cwd: repoDir },
      );
  }
  return readIndexedBundleDiff(repoDir, files, commandRunner);
}

function readIndexedBundleDiff(
  repoDir: string,
  files: readonly string[],
  commandRunner: GitCommandRunner,
): Promise<string> {
  return commandRunner(
    [
      "git",
      "--literal-pathspecs",
      "diff",
      ...BUNDLE_DIFF_OPTIONS,
      "--",
      ...files,
    ],
    { cwd: repoDir, trimStdout: false },
  );
}

async function checkProposedChanges(
  input: BundleVerificationInput,
  readOnlyIndex: boolean,
) {
  const targets = input.candidates.flatMap((candidate) => candidate.targets);
  const allowedFiles = new Set(
    input.candidates.flatMap((candidate) => [
      ...candidateReservedPaths(candidate, input.trackedPaths),
    ]),
  );
  const sourceRoots = await allowedSourceRoots(input, targets, allowedFiles);
  // A mixed reset exposes changes even if the agent staged or committed them.
  if (!readOnlyIndex)
    await input.commandRunner(["git", "reset", "--mixed", input.baseSha], {
      cwd: input.repoDir,
    });
  const changedFiles = await verifiedChangedFiles(
    input,
    allowedFiles,
    sourceRoots,
    input.reservedPaths,
  );
  await assertExactTargets(input, targets, changedFiles);
  const readDiff = readOnlyIndex ? readIndexedBundleDiff : readBundleDiff;
  const patch = await readDiff(
    input.repoDir,
    changedFiles,
    input.commandRunner,
  );
  if (patch.length === 0)
    throw new Error("The proposed dependency diff is empty.");
  return { allowedFiles, sourceRoots, targets, changedFiles, patch };
}

function proposalEvidence({
  targets,
  changedFiles,
  patch,
}: ExpectedProposal & { targets: RenovateTarget[] }): ProposedBundleEvidence {
  return {
    changedFiles,
    demo: verifiedPinTable(targets),
    patch,
    diffSha256: new Bun.CryptoHasher("sha256").update(patch).digest("hex"),
  };
}

export async function inspectProposedRenovateBundle(
  input: BundleVerificationInput,
): Promise<ProposedBundleEvidence> {
  const proposal = await checkProposedChanges(input, false);
  // The verifier repeats this check after its install. Failing here saves that run.
  await assertRankedBunIntegrity(input, proposal.targets);
  return proposalEvidence(proposal);
}

async function verifyBundle(
  input: BundleVerificationInput,
  mode: VerificationMode,
): Promise<PreparedBundleEvidence> {
  const offline = mode.kind === "offline";
  const {
    allowedFiles,
    sourceRoots,
    targets,
    changedFiles,
    patch: beforeChecks,
  } = await checkProposedChanges(input, offline);
  if (
    offline &&
    (beforeChecks !== mode.expected.patch ||
      changedFiles.toSorted().join("\0") !==
        mode.expected.changedFiles.toSorted().join("\0"))
  ) {
    throw new Error("Offline verifier received a different proposal patch.");
  }
  if (!offline) await cleanIgnoredAgentArtifacts(input);
  const runCheck =
    mode.kind === "local" && mode.sandbox
      ? sandboxBundleVerification(input)
      : input.commandRunner;
  await rootInstallWithoutHooks(input.repoDir, (args, { cwd, env }) =>
    offline
      ? runCheck([...args, "--offline"], {
          cwd,
          env: { ...env, BUN_INSTALL_CACHE_DIR: mode.cacheDir },
        })
      : runCheck(args, { cwd, ...(env === undefined ? {} : { env }) }),
  );
  await assertRankedBunIntegrity(input, targets);
  if (offline || mode.sandbox)
    await assertInstalledBunVersions(input.repoDir, targets);
  const commands = bundleVerificationCommands(input, offline).filter(
    (check) => !offline || !needsBundleRegistryAccess(check.args),
  );
  for (const check of commands) await runCheck(check.args, { cwd: check.cwd });
  const verifiedFiles = await verifiedChangedFiles(
    input,
    allowedFiles,
    sourceRoots,
    input.reservedPaths,
  );
  const readDiff = offline ? readIndexedBundleDiff : readBundleDiff;
  const patch = await readDiff(
    input.repoDir,
    verifiedFiles,
    input.commandRunner,
  );
  if (
    patch !== beforeChecks ||
    changedFiles.join("\0") !== verifiedFiles.join("\0")
  )
    throw new Error("Verification changed the prepared dependency diff.");
  return {
    ...proposalEvidence({ targets, changedFiles: verifiedFiles, patch }),
    verificationSummary: [
      "- Exact ranked pins and repository path scope verified.",
      offline
        ? "- `bun install --offline --frozen-lockfile --ignore-scripts` passed."
        : "- `bun install --frozen-lockfile --ignore-scripts` passed.",
      ...commands.map((check) => `- \`${check.args.join(" ")}\` passed.`),
    ].join("\n"),
  };
}

export function verifyPreparedRenovateBundle(
  input: BundleVerificationInput & { verificationSandbox: boolean },
): Promise<PreparedBundleEvidence> {
  return verifyBundle(input, {
    kind: "local",
    sandbox: input.verificationSandbox,
  });
}

export function verifyPreparedRenovateBundleOffline(
  input: BundleVerificationInput & {
    bunCacheDir: string;
    expected: ExpectedProposal;
  },
): Promise<PreparedBundleEvidence> {
  return verifyBundle(input, {
    kind: "offline",
    cacheDir: input.bunCacheDir,
    expected: input.expected,
  });
}
