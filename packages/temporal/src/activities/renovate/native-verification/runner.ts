import { cp, mkdir, unlink, writeFile } from "node:fs/promises";
import { RENOVATE_VERIFICATION_ACQUISITION_GIT_DIR } from "homelab/src/renovate-verification-policy.ts";
import { rootInstallWithoutHooks } from "#activities/bot-clone.ts";
import { isolatedRemediationCommandEnv } from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  runCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import {
  RenovateVerificationReceiptSchema,
  RenovateVerificationRequestSchema,
  type RenovateVerificationRequest,
} from "#lib/renovate-verification/contract.ts";
import { bundleVerificationCommands } from "#activities/renovate/bundle-verification-plan.ts";
import {
  cleanIgnoredAgentArtifacts,
  needsBundleRegistryAccess,
} from "#activities/renovate/bundle-sandbox.ts";
import {
  inspectProposedRenovateBundle,
  verifyPreparedRenovateBundleOffline,
  type ProposedBundleEvidence,
} from "#activities/renovate/bundle-verify.ts";
import { RENOVATE_REPOSITORY } from "#activities/renovate/publication.ts";

const workspace = "/workspace";
const repoDir = `${workspace}/monorepo`;
const acquireCache = "/cache";
const acquiredCache = "/acquired-cache";
const verificationCache = `${workspace}/verification-cache`;
const requestPath = "/request/request.json";
const repoUrl = `https://github.com/${RENOVATE_REPOSITORY.owner}/${RENOVATE_REPOSITORY.repo}.git`;

type Phase = "acquire" | "verify";

async function isolatedCommands(
  phase: Phase,
  cache: string,
): Promise<GitCommandRunner> {
  const home = `${workspace}/${phase}-home`;
  const tmp = `${workspace}/${phase}-tmp`;
  const xdgCache = `${home}/cache`;
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(tmp, { recursive: true }),
  ]);
  if (phase === "verify") {
    await Promise.all([
      cp("/opt/renovate-test-server", tmp, { recursive: true }),
      // Prisma touches the cached engine before copying it into node_modules.
      cp("/opt/renovate-prisma-cache/prisma", `${xdgCache}/prisma`, {
        recursive: true,
      }),
    ]);
  }
  const environment = {
    CI: "true",
    HOME: home,
    TMPDIR: tmp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    // fsGroup makes the dedicated metadata volume writable to acquisition
    // but leaves its root owned by the node. Trust only this exact checkout.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: repoDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GOTOOLCHAIN: "local",
    BUN_INSTALL_CACHE_DIR: `${cache}/bun`,
    CARGO_HOME: `${cache}/cargo`,
    GOMODCACHE: `${cache}/go-mod`,
    GOPATH: `${home}/go`,
    UV_CACHE_DIR: `${cache}/uv`,
    NUGET_PACKAGES: `${cache}/nuget`,
    DOTNET_CLI_HOME: home,
    XDG_CACHE_HOME: xdgCache,
    ...(phase === "verify"
      ? {
          CARGO_NET_OFFLINE: "true",
          GOPROXY: "off",
          UV_OFFLINE: "1",
          CI_PREINSTALLED_NODE: "/usr/local/bin/node",
          CI_PREINSTALLED_TEMPORAL: "/usr/local/bin/temporal",
          CI_VITEST_MAX_WORKERS: "2",
          MEDIA_NATIVE_TOOLS_IMAGE_ROOT: "/app",
        }
      : {}),
  };
  return (args, options) =>
    runCommand(args, {
      ...options,
      env: isolatedRemediationCommandEnv({ ...options.env, ...environment }),
    });
}

function requireExpectedPatch(
  request: RenovateVerificationRequest,
  evidence: ProposedBundleEvidence,
): void {
  if (
    evidence.diffSha256 !== request.diffSha256 ||
    evidence.patch !== request.patch ||
    JSON.stringify(evidence.changedFiles.toSorted()) !==
      JSON.stringify(request.changedFiles.toSorted())
  ) {
    throw new Error(
      "Native Renovate checkout differs from the exact proposal.",
    );
  }
}

async function checkoutRequest(
  request: RenovateVerificationRequest,
  git: GitCommandRunner,
): Promise<void> {
  await mkdir(repoDir, { recursive: true });
  const options = { cwd: repoDir };
  await git(
    [
      "git",
      "init",
      "--template=",
      `--separate-git-dir=${RENOVATE_VERIFICATION_ACQUISITION_GIT_DIR}`,
    ],
    options,
  );
  await git(["git", "config", "core.hooksPath", "/dev/null"], options);
  await git(
    ["git", "fetch", "--no-tags", "--depth", "1", repoUrl, request.baseSha],
    { ...options, redactOutput: true, operation: "renovate-native-fetch" },
  );
  await git(["git", "checkout", "--detach", "FETCH_HEAD"], options);
  const patchPath = `${workspace}/verified-input.patch`;
  await writeFile(patchPath, request.patch, { flag: "wx", mode: 0o600 });
  await git(
    ["git", "apply", "--binary", "--whitespace=nowarn", "--", patchPath],
    { ...options, redactOutput: true, operation: "renovate-native-apply" },
  );
}

async function verificationInput(
  request: RenovateVerificationRequest,
  commandRunner: GitCommandRunner,
) {
  const head = await commandRunner(["git", "rev-parse", "HEAD"], {
    cwd: repoDir,
  });
  if (head !== request.baseSha)
    throw new Error("Native Renovate checkout has an unexpected base.");
  const tracked = await commandRunner(
    ["git", "ls-tree", "-r", "--name-only", "-z", head],
    { cwd: repoDir, trimStdout: false },
  );
  return {
    repoDir,
    tempDir: workspace,
    baseSha: head,
    commandRunner,
    candidates: request.candidates,
    reservedPaths: new Set<string>(),
    trackedPaths: new Set(tracked.split("\0").filter(Boolean)),
  };
}

async function acquire(request: RenovateVerificationRequest): Promise<void> {
  const commands = await isolatedCommands("acquire", acquireCache);
  await checkoutRequest(request, commands);
  const input = await verificationInput(request, commands);
  requireExpectedPatch(request, await inspectProposedRenovateBundle(input));
  await rootInstallWithoutHooks(repoDir, (args, { cwd, env }) =>
    commands(args, { cwd, ...(env === undefined ? {} : { env }) }),
  );
  for (const { args, cwd } of bundleVerificationCommands(input)) {
    const validatesPythonLock = args[0] === "uv" && args[1] === "lock";
    if (!validatesPythonLock && !needsBundleRegistryAccess(args)) continue;
    const acquisition =
      args[0] === "go" && args[1] === "mod" ? [...args, "all"] : args;
    await commands(acquisition, { cwd });
  }
  await cleanIgnoredAgentArtifacts(input);
  // The verifier mounts the same metadata read-only at this path. Removing
  // the gitdir pointer lets the runtime create its mount point in our checkout.
  await unlink(`${repoDir}/.git`);
}

async function verify(request: RenovateVerificationRequest): Promise<void> {
  await cp(acquiredCache, verificationCache, { recursive: true });
  const commands = await isolatedCommands("verify", verificationCache);
  const input = await verificationInput(request, commands);
  const evidence = await verifyPreparedRenovateBundleOffline({
    ...input,
    bunCacheDir: `${verificationCache}/bun`,
    expected: request,
  });
  requireExpectedPatch(request, evidence);
  const verificationSha256 = Bun.CryptoHasher.hash(
    "sha256",
    JSON.stringify({
      summary: evidence.verificationSummary,
      checks: bundleVerificationCommands(input, true),
    }),
    "hex",
  );
  const receipt = RenovateVerificationReceiptSchema.parse({
    version: 1,
    baseSha: request.baseSha,
    diffSha256: request.diffSha256,
    verificationSha256,
  });
  await Bun.write("/dev/termination-log", JSON.stringify(receipt));
}

if (import.meta.main) {
  const request = RenovateVerificationRequestSchema.parse(
    await Bun.file(requestPath).json(),
  );
  const phase = Bun.argv[2];
  if (phase === "acquire") await acquire(request);
  else if (phase === "verify") await verify(request);
  else
    throw new Error(
      "Renovate verifier requires an acquisition or verification phase.",
    );
}
