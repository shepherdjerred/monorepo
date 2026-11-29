import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import {
  annotate,
  ensureBuilder,
  execute,
  manifestDigest,
  pushImages,
  runSmoke,
  selectedTargets,
  type CommandExecutor,
} from "./bake-images.ts";
import { publicationTargets } from "./prune-unaffected-targets.ts";
import {
  renderBakeConfig,
  runBakeConfigCli,
  serializeBakeConfig,
} from "./bake/config.ts";
import { runExactInfrastructureSmoke } from "./smoke/infrastructure-smoke.ts";
import { lastSuccessfulImageReleaseCommit } from "./live-version-catalog.ts";
import { writeFallbackReport } from "./image-selection-report.ts";
import {
  assertImageSourceLabel,
  CI_IMAGE_IGNORED_ENV_PREFIXES,
  EXACT_SMOKE_HARNESS,
  exactSmokeHarnessChanged,
  imageRuntimeFingerprint,
  runtimeFingerprintFromImage,
} from "./application-image-runtime.ts";
import { runExactCandidateSmoke } from "./smoke/application-image-smoke.ts";
import { parseStringArray } from "../../../scripts/lib/json.ts";
import type { BuildxCommandResult } from "./bake-retry.ts";
import { TransientError } from "../../../scripts/lib/transient-error.ts";
import { productionBakeEnvironment } from "./production-bake-environment.ts";
import {
  ALL_IMAGE_TARGETS,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "./image-targets.ts";
import {
  caddyfileEntitlementArguments,
  expandTargets,
  knownImageTargets,
  parseBakeArguments,
  parseImageSelection,
} from "../migration-core.ts";
import { imageIdentity } from "../../../scripts/lib/image-pin-catalog.ts";
import { publicationOwners } from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import {
  CATALOG_CORE,
  type CatalogCore,
} from "../../../packages/ops-model/src/delivery-catalog/core.ts";
import { ArtifactVersionSchema } from "../../../packages/delivery/src/shared/artifact-contract.ts";
import type { ArtifactVersion } from "../../../packages/delivery/src/shared/contract.ts";

test("publication excludes retired recipes even when selected or missing", () => {
  const core: CatalogCore = {
    ...CATALOG_CORE,
    services: CATALOG_CORE.services.map((service) =>
      service.id === "arcade"
        ? { ...service, lifecycle: "retired" as const }
        : service,
    ),
  };
  const targets = publicationTargets(
    ["arcade", "infra"],
    new Map(),
    publicationOwners({ core }),
  );
  expect(targets).not.toContain("arcade");
  expect(targets).toContain("streambot");
  expect(targets).toContain("the-storm-server");
  expect(publicationTargets([], new Map(), publicationOwners())).toContain(
    "arcade",
  );
});

test("Bake config CLI writes the canonical generated config", async () => {
  const writes: string[] = [];
  await runBakeConfigCli(
    ["--write"],
    {},
    {
      exists: async () => false,
      read: async () => null,
      write: async (contents) => writes.push(contents),
      stdout: async () => null,
    },
  );
  expect(writes).toEqual([serializeBakeConfig(renderBakeConfig())]);
});

test("Bake config CLI checks generated config and reports stale files", async () => {
  const canonical = renderBakeConfig();
  await runBakeConfigCli(
    ["--check"],
    {},
    {
      exists: async () => true,
      read: async () => canonical,
      write: async () => null,
      stdout: async () => null,
    },
  );

  await expect(
    runBakeConfigCli(
      ["--check"],
      {},
      {
        exists: async () => false,
        read: async () => canonical,
        write: async () => null,
        stdout: async () => null,
      },
    ),
  ).rejects.toThrow("docker-bake.json is stale");
  await expect(
    runBakeConfigCli(
      ["--check"],
      {},
      {
        exists: async () => true,
        read: async () => ({ stale: true }),
        write: async () => null,
        stdout: async () => null,
      },
    ),
  ).rejects.toThrow("docker-bake.json is stale");
});

test("Bake config CLI writes environment-specific JSON to stdout", async () => {
  const output: string[] = [];
  const env = { PUSH_IMAGES: "true", GIT_SHA: "commit" };
  await runBakeConfigCli(["--stdout"], env, {
    exists: async () => false,
    read: async () => null,
    write: async () => null,
    stdout: async (contents) => output.push(contents),
  });
  expect(output).toEqual([serializeBakeConfig(renderBakeConfig(env))]);
});

test("Bake config CLI rejects malformed arguments and unknown modes", async () => {
  const io = {
    exists: async () => false,
    read: async () => null,
    write: async () => null,
    stdout: async () => null,
  };
  await expect(runBakeConfigCli(["--write", "extra"], {}, io)).rejects.toThrow(
    "Expected exactly one Bake config mode",
  );
  await expect(runBakeConfigCli(["--unknown"], {}, io)).rejects.toThrow(
    "Expected --write, --check, or --stdout",
  );
  await expect(runBakeConfigCli([], {}, io)).rejects.toThrow(
    "Expected --write, --check, or --stdout",
  );
});
function commandResult(
  exitCode = 0,
  stdout = "",
  stderr = "",
): BuildxCommandResult {
  return { exitCode, stdout, stderr };
}
function qualifiedInventory(
  entries: readonly {
    readonly name: string;
    readonly value: string;
    readonly sourceRevision?: string;
  }[],
) {
  return new Map(
    entries
      .filter((entry) => !entry.name.endsWith("/prod"))
      .map((entry) => {
        const name = entry.name.split("/")[1];
        if (name === undefined) throw new Error("Missing fixture image name");
        const [version, digest] = entry.value.split("@");
        return [
          name,
          ArtifactVersionSchema.parse({
            ...imageIdentity(name),
            id: `original/${name}`,
            buildId: "original-build",
            sourceRevision: entry.sourceRevision ?? "a".repeat(40),
            createdAt: "2026-10-17T12:00:00.000Z",
            version,
            digest,
          }),
        ] as const;
      }),
  );
}
async function targetSelectionFailureExecutor(
  command: readonly string[],
): Promise<BuildxCommandResult> {
  return command.includes("merge-base")
    ? commandResult(0, "base\n")
    : commandResult(1);
}
async function scopedPushExecutor(): Promise<BuildxCommandResult> {
  return commandResult(0, '["scout-for-lol"]');
}
async function greenCommit(): Promise<string> {
  return "green";
}
async function currentGreenCommit(): Promise<string> {
  return "current";
}
async function invalidManifestExecutor(): Promise<BuildxCommandResult> {
  return commandResult(0, JSON.stringify({ digest: "latest" }));
}
async function failingExecutor(): Promise<BuildxCommandResult> {
  return commandResult(1);
}
async function transientInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    1,
    "",
    "error: failed to do request: connection reset by peer",
  );
}
async function notFoundInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    1,
    "",
    `ghcr.io/example@sha256:${"a".repeat(64)}: not found`,
  );
}
async function manifestUnknownInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(1, "", "MANIFEST_UNKNOWN: manifest unknown");
}
async function httpNotFoundInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    1,
    "",
    "unexpected status from HEAD request: 404 Not Found",
  );
}
async function rateLimitedInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(1, "", "429 Too Many Requests");
}

async function credentialErrorInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    1,
    "",
    "error getting credentials: docker-credential-desktop: executable file not found in $PATH",
  );
}
async function unclassifiedInspectExecutor(): Promise<BuildxCommandResult> {
  return commandResult(1, "", "unauthorized: authentication required");
}

async function imageExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    0,
    JSON.stringify({
      architecture: "amd64",
      os: "linux",
      rootfs: { type: "layers", diff_ids: ["sha256:one", "sha256:two"] },
      config: { Cmd: ["bun", "src/index.ts"], WorkingDir: "/app" },
      created: "ignored",
      history: [{ created: "ignored" }],
    }),
  );
}

async function validSourceLabelExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    0,
    JSON.stringify({
      "org.opencontainers.image.source":
        "https://github.com/shepherdjerred/monorepo",
    }),
  );
}

async function wrongSourceLabelExecutor(): Promise<BuildxCommandResult> {
  return commandResult(
    0,
    JSON.stringify({
      "org.opencontainers.image.source": "https://github.com/other/repo",
    }),
  );
}

test("grants caddyfile read access to smoke and push bakes", () => {
  expect(
    caddyfileEntitlementArguments(
      ["streambot", "caddy-s3proxy"],
      "/tmp/caddyfile.generated",
    ),
  ).toEqual(["--allow", "fs.read=/tmp/caddyfile.generated"]);
  expect(caddyfileEntitlementArguments(["streambot"])).toEqual([]);
  expect(() => caddyfileEntitlementArguments(["caddy-s3proxy"])).toThrow(
    "CADDYFILE_SMOKE_PATH is required for caddy-s3proxy",
  );
});

test("resolves Bake with the production image environment", () => {
  expect(
    productionBakeEnvironment(
      {
        KEEP: "value",
        PUSH_CACHE: "false",
        PUSH_IMAGES: "false",
        VERSION: "dev",
      },
      {
        version: "42",
        gitSha: "commit",
        contractHash: "contract",
      },
    ),
  ).toEqual({
    KEEP: "value",
    VERSION: "42",
    GIT_SHA: "commit",
    CANDIDATE_ID: "commit-42",
    CONTRACT_HASH: "contract",
    PUSH_CACHE: "true",
    PUSH_IMAGES: "true",
  });
});

test("expands the infra group into invokable targets", () => {
  expect(expandTargets(["infra"])).toContain("caddy-s3proxy");
  expect(expandTargets(["infra"])).toContain("the-storm-server");
  expect(expandTargets(["infra"])).toContain("glitter-boys-launcher");
  expect(expandTargets(["infra"])).not.toContain("infra");
});

test("shares its full-build target universe with the image selector", () => {
  expect(knownImageTargets).toEqual(ALL_IMAGE_TARGETS);
  expect(knownImageTargets).toContain("streambot");
  expect(knownImageTargets).not.toContain("glitter-boys-launcher");
});

test("rejects an unknown canonical recipe before production effects", async () => {
  const commands: string[][] = [];
  await expect(
    pushImages(
      {
        targets: ["unregistered"],
        commit: "commit",
        buildNumber: "42",
        contractHash: "contract",
      },
      {
        executor: async (command) => {
          commands.push([...command]);
          return commandResult();
        },
        environment: {},
        readRetainableImages: async () => new Map(),
      },
    ),
  ).rejects.toThrow("Unknown CI image recipe");
  expect(commands).toEqual([]);
});

test("runs the default application candidate smoke check", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const commands: string[][] = [];
  await pushImages(
    {
      targets: ["streambot"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
    },
    {
      executor: async (command) => {
        commands.push([...command]);
        return commandResult();
      },
      environment: {},
      readRetainableImages: async () => new Map(),
      getManifestDigest: async () => digest,
      verifyPrivateRepositories: async (targets) => {
        expect(targets).toEqual(["streambot"]);
        expect(commands).toEqual([]);
      },
      verifyRegistryAccess: () => Promise.resolve(),
      verifySourceLabel: () => Promise.resolve(),
      getRuntimeFingerprint: async () => "new",
      writeDeliveryMetadata: () => Promise.resolve(),
      writeText: () => Promise.resolve(),
    },
  );
  expect(commands.some((command) => command.includes("--file"))).toBe(true);
});

test("never pushes when preflight cannot confirm private repositories", async () => {
  const commands: string[][] = [];
  await expect(
    pushImages(
      {
        targets: ["artifacts"],
        commit: "commit",
        buildNumber: "42",
        contractHash: "contract",
      },
      {
        executor: async (command) => {
          commands.push([...command]);
          return commandResult();
        },
        readRetainableImages: async () => new Map(),
        verifyPrivateRepositories: async () => {
          throw new Error("private repository prerequisite failed");
        },
      },
    ),
  ).rejects.toThrow("private repository prerequisite failed");
  expect(commands).toEqual([]);
});

test("only accepts documented flags", () => {
  expect(parseBakeArguments(["--affected"])).toEqual({
    affected: true,
    push: false,
    refresh: false,
  });
  expect(parseBakeArguments(["--push"])).toEqual({
    affected: false,
    push: true,
    refresh: false,
  });
  expect(() => parseBakeArguments(["--unknown"])).toThrow("Unknown");
  expect(() => parseBakeArguments(["--refresh"])).toThrow("requires --push");
  expect(() =>
    parseBakeArguments(["--push", "--refresh", "--affected"]),
  ).toThrow("cannot be combined");
  expect(knownImageTargets).toContain("scout-for-lol");
});

const rejectRefreshSelectionQuery: CommandExecutor = () => {
  throw new Error("refresh must not query changed files");
};

test("refresh selects all images without relying on source changes", async () => {
  expect(
    await selectedTargets(
      { affected: false, push: true, refresh: true },
      "same-source",
      rejectRefreshSelectionQuery,
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "OS package refresh requested",
  });
});

test("infrastructure smokes resolve each exact candidate digest", async () => {
  const commands: string[][] = [];
  const inputs: (string | undefined)[] = [];
  const executor: CommandExecutor = async (command, _environment, stdin) => {
    commands.push([...command]);
    inputs.push(stdin);
    return commandResult();
  };
  const candidate = `docker.io/shepherdjerred/example@sha256:${"a".repeat(64)}`;
  for (const target of INFRASTRUCTURE_IMAGE_TARGETS) {
    await runExactInfrastructureSmoke(target, candidate, executor, {
      CADDYFILE_SMOKE_PATH: "/tmp/caddy",
    });
    expect(commands.at(-1)).toContain(`${target}.target=smoke`);
    expect(commands.at(-1)?.slice(0, 5)).toEqual([
      "docker",
      "buildx",
      "bake",
      "-f",
      "-",
    ]);
    expect(commands.at(-1)).toContain(
      `${target}.args.SMOKE_SOURCE=${candidate}`,
    );
    if (target === "caddy-s3proxy") {
      expect(commands.at(-1)).toContain("--no-cache");
      expect(commands.at(-1)).toContain("fs.read=/tmp/caddy");
      expect(inputs.at(-1)).toContain("id=caddyfile,src=/tmp/caddy");
    } else {
      expect(commands.at(-1)).not.toContain("--no-cache");
    }
  }
  await expect(
    runExactInfrastructureSmoke("redlib", "unversioned", executor, {}),
  ).rejects.toThrow("immutable digest");
});

test("validates external JSON arrays", () => {
  expect(parseStringArray(["one", "two"], "targets")).toEqual(["one", "two"]);
  expect(() => parseStringArray({}, "targets")).toThrow("array");
  expect(() => parseStringArray(["one", 2], "targets")).toThrow(
    "only contain strings",
  );
});
test("fails open when image selection output is malformed", () => {
  for (const output of ["not-json", "{}", '["streambot", 42]']) {
    const result = parseImageSelection(output);
    expect(result.targets).toEqual(knownImageTargets);
    expect(result.fallbackReason).toContain("malformed output");
  }
});
test("fails open when image selection names an unknown target", () => {
  const result = parseImageSelection('["unknown-image"]');
  expect(result.targets).toEqual(knownImageTargets);
  expect(result.fallbackReason).toBe("image selector returned invalid targets");
});
test("executes commands and preserves stdout, stderr, and exit status", async () => {
  const result = await execute([
    "bun",
    "-e",
    'console.log("command-output"); console.error("command-error")',
  ]);
  expect(result).toEqual({
    exitCode: 0,
    stdout: "command-output\n",
    stderr: "command-error\n",
  });
});
test("annotates with the expected report arguments", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return commandResult();
  };
  await annotate(["--report", "selection.json"], executor);
  expect(commands).toEqual([
    [
      "bun",
      "--no-install",
      "ci/scripts/reporting/annotate-image-summary.ts",
      "--report",
      "selection.json",
    ],
  ]);
});
test("keeps optional image annotation failures nonfatal", async () => {
  await expect(
    annotate(["--report", "selection.json"], async () => commandResult(1)),
  ).resolves.toBeUndefined();
});
test("uses the image-release base the extension resolved, after validating it", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return commandResult();
  };

  expect(
    await lastSuccessfulImageReleaseCommit("current", executor, {
      CI_LAST_IMAGE_RELEASE_COMMIT: "image-green-commit",
      CI_LAST_IMAGE_RELEASE_PIPELINE: "6485",
    }),
  ).toBe("image-green-commit");
  // An environment variable is not proof the commit is in this checkout.
  expect(commands).toEqual([
    ["git", "cat-file", "-e", "image-green-commit^{commit}"],
    ["git", "merge-base", "--is-ancestor", "image-green-commit", "current"],
  ]);
  expect(
    await lastSuccessfulImageReleaseCommit("current", executor, {}),
  ).toBeUndefined();
});

test("builds every image when a legacy extension supplies a commit without artifact coordinates", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    throw new Error("must not use an unaddressable image release base");
  };
  expect(
    await lastSuccessfulImageReleaseCommit("current", executor, {
      CI_LAST_IMAGE_RELEASE_COMMIT: "image-green-commit",
    }),
  ).toBeUndefined();
  expect(
    await selectedTargets(
      { affected: false, push: true },
      "current",
      executor,
      (commit) =>
        lastSuccessfulImageReleaseCommit(commit, executor, {
          CI_LAST_IMAGE_RELEASE_COMMIT: "image-green-commit",
        }),
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "could not resolve last completed main image release",
  });
  expect(commands).toEqual([]);
});

test("rejects malformed release artifact coordinates instead of narrowing image selection", async () => {
  await expect(
    lastSuccessfulImageReleaseCommit("current", async () => commandResult(), {
      CI_LAST_IMAGE_RELEASE_COMMIT: "image-green-commit",
      CI_LAST_IMAGE_RELEASE_PIPELINE: "../6485",
    }),
  ).rejects.toThrow("Image release pipeline must be a positive safe integer");
});

test("selects affected image targets from the merge base", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return command.includes("merge-base")
      ? commandResult(0, "base-commit\n")
      : commandResult(0, '["streambot"]\n');
  };

  expect(
    await selectedTargets({ affected: true, push: false }, "current", executor),
  ).toEqual({
    targets: ["streambot"],
    fallbackReason: "",
  });
  expect(commands[1]).toEqual([
    "bun",
    "--no-install",
    "ci/scripts/selectors/select-image-targets.ts",
    "--base",
    "base-commit",
    "--reasons-out",
    "image-selection-report.json",
  ]);
});

test("falls back to all images when target selection fails", async () => {
  expect(
    await selectedTargets(
      { affected: true, push: false },
      "current",
      targetSelectionFailureExecutor,
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "image selector failed",
  });
  expect(
    await selectedTargets(
      { affected: false, push: false },
      "current",
      targetSelectionFailureExecutor,
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "full build requested (no --affected/--push scoping)",
  });
});

test("uses the last completed image-release commit for scoped pushes", async () => {
  expect(
    await selectedTargets(
      { affected: false, push: true },
      "current",
      scopedPushExecutor,
      greenCommit,
    ),
  ).toEqual({
    targets: ["scout-for-lol"],
    fallbackReason: "",
  });
});

test("builds every known image target for the fixed CI I/O corpus", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return commandResult(0, '["streambot"]');
  };

  expect(
    await selectedTargets(
      {
        affected: false,
        push: true,
        environment: {
          CI_IO_FIXED_CORPUS: "true",
          CI_COMMIT_BRANCH: "main",
        },
      },
      "current",
      executor,
      greenCommit,
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "fixed CI I/O corpus requested",
  });
  expect(commands).toEqual([]);
});

test("uses a same-head green base as an empty image diff", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return commandResult(0, "[]\n");
  };

  expect(
    await selectedTargets(
      { affected: false, push: true },
      "current",
      executor,
      currentGreenCommit,
    ),
  ).toEqual({ targets: [], fallbackReason: "" });
  expect(commands[0]).toContain("current");
});

test("validates image manifest digests", async () => {
  const digest = `sha256:${"a".repeat(64)}`;
  const success: CommandExecutor = async () =>
    commandResult(0, JSON.stringify({ digest }));

  expect(await manifestDigest("example:tag", success)).toBe(digest);
  await expect(
    manifestDigest("example:tag", invalidManifestExecutor),
  ).rejects.toThrow("Invalid manifest digest");
  await expect(manifestDigest("example:tag", failingExecutor)).rejects.toThrow(
    "Could not inspect",
  );
});

test("fingerprints rootfs and runtime OCI config without build identity", async () => {
  const base = {
    architecture: "amd64",
    os: "linux",
    rootfs: { type: "layers", diff_ids: ["sha256:one"] },
    config: {
      Cmd: ["bun", "src/index.ts"],
      Env: ["PATH=/usr/bin", "VERSION=1", "GIT_SHA=old"],
      WorkingDir: "/app",
    },
    created: "yesterday",
    history: [{ created_by: "old builder" }],
  };
  const reordered = {
    history: [{ created_by: "new builder" }],
    created: "today",
    config: {
      WorkingDir: "/app",
      Env: ["PATH=/usr/bin", "VERSION=2", "GIT_SHA=new"],
      Cmd: ["bun", "src/index.ts"],
    },
    rootfs: { diff_ids: ["sha256:one"], type: "layers" },
    os: "linux",
    architecture: "amd64",
  };
  expect(runtimeFingerprintFromImage(reordered)).toBe(
    runtimeFingerprintFromImage(base),
  );
  expect(
    runtimeFingerprintFromImage({
      ...base,
      config: { ...base.config, Cmd: ["bun", "src/worker.ts"] },
    }),
  ).not.toBe(runtimeFingerprintFromImage(base));
  expect(
    runtimeFingerprintFromImage({
      ...base,
      config: { ...base.config, User: "1001:1001" },
    }),
  ).not.toBe(runtimeFingerprintFromImage(base));
  expect(
    runtimeFingerprintFromImage({ ...base, "os.version": "next" }),
  ).not.toBe(runtimeFingerprintFromImage(base));
  expect(await imageRuntimeFingerprint("example:tag", imageExecutor)).toMatch(
    /^[a-f\d]{64}$/,
  );
  // A bare, unclassified inspect failure (no recognized signature) must fail
  // loud rather than masquerade as an unresolvable image.
  await expect(
    imageRuntimeFingerprint("example:tag", failingExecutor),
  ).rejects.toThrow("Unclassified failure inspecting example:tag");
  expect(() => runtimeFingerprintFromImage({})).toThrow(
    "architecture, os, and rootfs",
  );
});

test("validates optional OCI runtime metadata", () => {
  const base = {
    architecture: "amd64",
    os: "linux",
    rootfs: { type: "layers", diff_ids: ["sha256:one"] },
    config: {},
  };
  expect(() => runtimeFingerprintFromImage(null)).toThrow(
    "image metadata must be an object",
  );
  expect(() => runtimeFingerprintFromImage({ ...base, config: null })).toThrow(
    "image runtime config must be an object",
  );
  expect(() =>
    runtimeFingerprintFromImage({
      ...base,
      rootfs: { diff_ids: ["sha256:one"] },
    }),
  ).toThrow("image rootfs must contain a type");
  expect(() =>
    runtimeFingerprintFromImage({ ...base, "os.version": 1 }),
  ).toThrow("image os.version must be a string");
  expect(
    runtimeFingerprintFromImage({
      ...base,
      "os.features": ["feature-one"],
      config: { enabled: true, retries: 3, optional: null },
    }),
  ).toMatch(/^[a-f\d]{64}$/u);
});

test("requires the effective candidate OCI source label", async () => {
  const image = `docker.io/shepherdjerred/example@sha256:${"a".repeat(64)}`;
  await expect(
    assertImageSourceLabel(image, validSourceLabelExecutor),
  ).resolves.toBeUndefined();
  await expect(
    assertImageSourceLabel(image, wrongSourceLabelExecutor),
  ).rejects.toThrow("must carry org.opencontainers.image.source");
  await expect(
    assertImageSourceLabel(image, async () => commandResult(0, "{")),
  ).rejects.toBeInstanceOf(TransientError);
  await expect(
    assertImageSourceLabel(image, transientInspectExecutor),
  ).rejects.toBeInstanceOf(TransientError);
  await expect(
    assertImageSourceLabel(image, manifestUnknownInspectExecutor),
  ).rejects.toBeInstanceOf(TransientError);
  await expect(
    assertImageSourceLabel(image, httpNotFoundInspectExecutor),
  ).rejects.toBeInstanceOf(TransientError);
  await expect(
    assertImageSourceLabel(
      "docker.io/shepherdjerred/example:missing",
      httpNotFoundInspectExecutor,
    ),
  ).rejects.not.toBeInstanceOf(TransientError);
});

test("keeps build-identity env for CI images while dropping it for application images", () => {
  const base = {
    architecture: "amd64",
    os: "linux",
    rootfs: { type: "layers", diff_ids: ["sha256:one"] },
    config: {
      Env: ["PATH=/usr/bin", "VERSION=1", "GIT_SHA=old"],
    },
  };
  const bumped = {
    ...base,
    config: { Env: ["PATH=/usr/bin", "VERSION=2", "GIT_SHA=new"] },
  };
  // Application default treats VERSION=/GIT_SHA= as disposable build identity.
  expect(runtimeFingerprintFromImage(bumped)).toBe(
    runtimeFingerprintFromImage(base),
  );
  // CI images carry no disposable identity, so those entries are meaningful
  // configuration and must change the fingerprint.
  expect(
    runtimeFingerprintFromImage(bumped, CI_IMAGE_IGNORED_ENV_PREFIXES),
  ).not.toBe(runtimeFingerprintFromImage(base, CI_IMAGE_IGNORED_ENV_PREFIXES));
});

test("classifies inspect failures as transient, missing, or unclassified", async () => {
  const image = `ghcr.io/example@sha256:${"a".repeat(64)}`;
  // A transient registry/BuildKit failure must be preserved as a retryable
  // TransientError, not silently misclassified as an unresolvable image.
  await expect(
    imageRuntimeFingerprint(image, transientInspectExecutor),
  ).rejects.toBeInstanceOf(TransientError);

  // Registry rate limiting (429 / TOOMANYREQUESTS) is transient too.
  await expect(
    imageRuntimeFingerprint(image, rateLimitedInspectExecutor),
  ).rejects.toBeInstanceOf(TransientError);

  // A genuine missing manifest — tied to the requested digest, or a registry
  // MANIFEST_UNKNOWN code — remains `undefined` (the legitimate pin-unresolvable
  // signal).
  expect(
    await imageRuntimeFingerprint(image, notFoundInspectExecutor),
  ).toBeUndefined();
  expect(
    await imageRuntimeFingerprint(image, manifestUnknownInspectExecutor),
  ).toBeUndefined();

  // A "not found" that is NOT tied to the manifest (e.g. a missing credential
  // helper executable) is unclassified and must fail loud, not masquerade as an
  // unresolvable pin.
  await expect(
    imageRuntimeFingerprint(image, credentialErrorInspectExecutor),
  ).rejects.toThrow("Unclassified failure inspecting");

  // Any other unclassified failure fails loud as a plain Error (not a
  // TransientError, not `undefined`), so it never promotes against an
  // unreadable pin.
  let caught: unknown;
  try {
    await imageRuntimeFingerprint(image, unclassifiedInspectExecutor);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught).not.toBeInstanceOf(TransientError);
  expect(String(caught)).toContain("Unclassified failure inspecting");
});

test("creates the remote BuildKit builder only when missing", async () => {
  const existing: string[][] = [];
  await ensureBuilder(async (command) => {
    existing.push([...command]);
    return commandResult();
  });
  expect(existing).toEqual([["docker", "buildx", "inspect", "ci"]]);

  const created: string[][] = [];
  await ensureBuilder(async (command) => {
    created.push([...command]);
    return command.includes("inspect") ? commandResult(1) : commandResult();
  });
  expect(created).toHaveLength(2);
  expect(created[1]).toContain(
    "tcp://buildkitd-buildkitd-service.buildkitd.svc.cluster.local:1234",
  );
});

test("runs smoke targets with contract and Caddyfile inputs", async () => {
  const commands: string[][] = [];
  const environments: Readonly<Record<string, string | undefined>>[] = [];
  const inputs: (string | undefined)[] = [];
  const executor: CommandExecutor = async (command, environment, stdin) => {
    commands.push([...command]);
    environments.push(environment ?? {});
    inputs.push(stdin);
    return commandResult();
  };

  await runSmoke(["caddy-s3proxy"], "contract", executor, {
    CADDYFILE_SMOKE_PATH: "/tmp/Caddyfile",
  });

  expect(commands[0]?.slice(0, 5)).toEqual([
    "docker",
    "buildx",
    "bake",
    "-f",
    "-",
  ]);
  expect(inputs[0]).toContain('"id=caddyfile,src=/tmp/Caddyfile"');
  expect(inputs[0]).toContain('"CONTRACT_HASH": "contract"');
  expect(commands[0]).toContain("caddy-s3proxy");
  expect(commands[0]).toContain("fs.read=/tmp/Caddyfile");
  expect(environments[0]).toMatchObject({
    VERSION: "dev",
    GIT_SHA: "unknown",
    CONTRACT_HASH: "contract",
    PUSH_CACHE: "false",
  });
});
test("runs application smoke against the exact candidate digest", async () => {
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    return commandResult();
  };
  const digest = `sha256:${"a".repeat(64)}`;
  await runExactCandidateSmoke(
    {
      target: "scout-for-lol",
      candidate: `docker.io/shepherdjerred/scout-for-lol@${digest}`,
      contractHash: "contract",
    },
    executor,
    {},
  );
  expect(commands).toHaveLength(1);
  expect(commands[0]).toContain("ci/application-image-smoke.Dockerfile");
  expect(commands[0]).toContain(
    `CANDIDATE_IMAGE=docker.io/shepherdjerred/scout-for-lol@${digest}`,
  );
  expect(commands[0]).toContain("SMOKE_TARGET=scout-for-lol");
  expect(commands[0]).toContain("EXPECTED_CONTRACT_HASH=contract");
  await expect(
    runExactCandidateSmoke(
      {
        target: "infra",
        candidate: "example@sha256:bad",
        contractHash: "",
      },
      executor,
      {},
    ),
  ).rejects.toThrow("not defined");
});

test("refresh smokes exact candidates, reuses identical runtime fingerprints, and preserves Starlight tags", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const commands: string[][] = [];
  const events: string[] = [];
  const manifestReferences: string[] = [];
  const deliveryWrites: {
    digests: Readonly<Record<string, string>>;
    retained: readonly ArtifactVersion[];
  }[] = [];
  const catalog = qualifiedInventory([
    {
      name: "shepherdjerred/streambot",
      value: `2.0.0-1@${pinned}`,
    },
    {
      name: "shepherdjerred/scout-for-lol",
      value: `2.0.0-2@${pinned}`,
    },
    {
      name: "shepherdjerred/scout-for-lol/prod",
      value: `2.0.0-1@${pinned}`,
    },
    {
      name: "shepherdjerred/starlight-karma-bot",
      value: `2.0.0-2@${pinned}`,
    },
    {
      name: "shepherdjerred/starlight-karma-bot/prod",
      value: `2.0.0-1@${pinned}`,
    },
  ]);
  const writes: { path: string; contents: string }[] = [];
  const inputs: (string | undefined)[] = [];
  const executor: CommandExecutor = async (command, _environment, stdin) => {
    commands.push([...command]);
    inputs.push(stdin);
    return commandResult();
  };

  await pushImages(
    {
      targets: ["streambot", "scout-for-lol", "starlight-karma-bot"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
      refresh: true,
      candidateId: "commit-42",
    },
    {
      executor,
      environment: {},
      readRetainableImages: async () => catalog,
      getManifestDigest: async (image) => {
        manifestReferences.push(image);
        events.push(`resolve:${image}`);
        return digest;
      },
      verifyPrivateRepositories: () => Promise.resolve(),
      verifyRegistryAccess: async (target, reference) => {
        events.push(`public:${target}:${reference}`);
      },
      verifySourceLabel: async (image) => {
        events.push(`source:${image}`);
      },
      getRuntimeFingerprint: async (image) => {
        events.push(`fingerprint:${image}`);
        if (image.includes("scout-for-lol")) {
          return "same";
        }
        if (image.includes("starlight-karma-bot") && image.endsWith(pinned)) {
          return;
        }
        return image.endsWith(pinned) ? "old" : "new";
      },
      smokeCandidate: async (target, candidate) => {
        events.push(`smoke:${target}:${candidate}`);
      },
      writeDeliveryMetadata: async (digests, retained) => {
        deliveryWrites.push({ digests, retained });
      },
      writeText: async (path, contents) => {
        writes.push({ path, contents });
      },
    },
  );

  expect(commands[0]).toContain("--push");
  expect(commands[0]?.slice(0, 5)).toEqual([
    "docker",
    "buildx",
    "bake",
    "-f",
    "-",
  ]);
  expect(inputs[0]).toContain(
    '"docker.io/shepherdjerred/streambot:candidate-commit-42"',
  );
  expect(inputs[0]).toContain('"type=image,rewrite-timestamp=true"');
  expect(commands[0]).toContain("--no-cache");
  expect(commands.some((command) => command.includes("imagetools"))).toBe(
    false,
  );
  expect(manifestReferences).toEqual([
    "docker.io/shepherdjerred/streambot:candidate-commit-42",
    "docker.io/shepherdjerred/scout-for-lol:candidate-commit-42",
    "docker.io/shepherdjerred/starlight-karma-bot:candidate-commit-42",
  ]);
  expect(events.filter((event) => event.startsWith("public:"))).toEqual([
    `public:streambot:${digest}`,
    `public:scout-for-lol:${digest}`,
    `public:starlight-karma-bot:${digest}`,
  ]);
  expect(events.filter((event) => event.startsWith("source:"))).toEqual([
    `source:docker.io/shepherdjerred/streambot@${digest}`,
    `source:docker.io/shepherdjerred/scout-for-lol@${digest}`,
    `source:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
  ]);
  expect(events[0]).toBe(
    "resolve:docker.io/shepherdjerred/streambot:candidate-commit-42",
  );
  expect(events[1]).toBe(`public:streambot:${digest}`);
  expect(events[2]).toBe(`source:docker.io/shepherdjerred/streambot@${digest}`);
  // Classification precedes exact-digest smoke, including for refreshes.
  expect(events[3]).toBe(
    `fingerprint:docker.io/shepherdjerred/streambot@${digest}`,
  );
  expect(events[4]).toBe(
    `fingerprint:docker.io/shepherdjerred/streambot@${pinned}`,
  );
  expect(events[5]).toBe(
    `smoke:streambot:docker.io/shepherdjerred/streambot@${digest}`,
  );
  expect(events.filter((event) => event.startsWith("smoke:"))).toEqual([
    `smoke:streambot:docker.io/shepherdjerred/streambot@${digest}`,
    `smoke:scout-for-lol:docker.io/shepherdjerred/scout-for-lol@${digest}`,
    `smoke:starlight-karma-bot:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
  ]);
  expect(
    events.indexOf(
      "resolve:docker.io/shepherdjerred/scout-for-lol:candidate-commit-42",
    ),
  ).toBeLessThan(events.indexOf(`public:scout-for-lol:${digest}`));
  expect(events.indexOf(`public:scout-for-lol:${digest}`)).toBeLessThan(
    events.indexOf(`source:docker.io/shepherdjerred/scout-for-lol@${digest}`),
  );
  expect(
    events.indexOf(`source:docker.io/shepherdjerred/scout-for-lol@${digest}`),
  ).toBeLessThan(
    events.indexOf(
      `fingerprint:docker.io/shepherdjerred/scout-for-lol@${digest}`,
    ),
  );
  expect(
    events.indexOf(
      "resolve:docker.io/shepherdjerred/starlight-karma-bot:candidate-commit-42",
    ),
  ).toBeLessThan(events.indexOf(`public:starlight-karma-bot:${digest}`));
  expect(events.indexOf(`public:starlight-karma-bot:${digest}`)).toBeLessThan(
    events.indexOf(
      `source:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
    ),
  );
  expect(
    events.indexOf(
      `source:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
    ),
  ).toBeLessThan(
    events.indexOf(
      `fingerprint:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
    ),
  );
  expect(
    events.indexOf(
      `fingerprint:docker.io/shepherdjerred/starlight-karma-bot@${pinned}`,
    ),
  ).toBeLessThan(
    events.indexOf(
      `smoke:starlight-karma-bot:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
    ),
  );
  // A content-unchanged candidate is never handed to Delivery as a new
  // artifact; its qualified original is retained instead. Every target was
  // built, so the retained list holds only that original.
  expect(deliveryWrites).toEqual([
    {
      digests: {
        "shepherdjerred/streambot": digest,
        "shepherdjerred/starlight-karma-bot": digest,
      },
      retained: [catalog.get("scout-for-lol")],
    },
  ]);
  expect(deliveryWrites[0]?.retained[0]?.digest).toBe(pinned);
  expect(JSON.parse(writes[0]?.contents ?? "")).toEqual([
    { image: "streambot", outcome: "bumped" },
    { image: "scout-for-lol", outcome: "content-unchanged" },
    {
      image: "starlight-karma-bot",
      outcome: "pin-unresolvable-bumped",
    },
  ]);
});

test("keeps an exact candidate fingerprint propagation miss transient", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const events: string[] = [];
  const missingFingerprint = new Map<string, string>().get("candidate");

  await expect(
    pushImages(
      {
        targets: ["streambot"],
        commit: "commit",
        buildNumber: "42",
        contractHash: "contract",
      },
      {
        executor: async () => commandResult(),
        environment: {},
        readRetainableImages: async () =>
          qualifiedInventory([
            {
              name: "shepherdjerred/streambot",
              value: `2.0.0-1@${pinned}`,
            },
          ]),
        getManifestDigest: async () => digest,
        verifyPrivateRepositories: () => Promise.resolve(),
        verifyRegistryAccess: async () => {
          events.push("public");
        },
        verifySourceLabel: async () => {
          events.push("source");
        },
        smokeCandidate: async () => {
          events.push("smoke");
        },
        getRuntimeFingerprint: async () => missingFingerprint,
      },
    ),
  ).rejects.toBeInstanceOf(TransientError);
  // An unclassifiable candidate is never smoked or registered.
  expect(events).toEqual(["public", "source"]);
});

test("keeps upstream provenance for infrastructure images", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const sourceChecks: string[] = [];
  const events: string[] = [];
  await pushImages(
    {
      targets: ["redlib"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
    },
    {
      executor: async () => commandResult(),
      environment: {},
      readRetainableImages: async () =>
        qualifiedInventory([
          {
            name: "shepherdjerred/redlib",
            value: `2.0.0-1@${pinned}`,
          },
        ]),
      getManifestDigest: async () => digest,
      verifyPrivateRepositories: () => Promise.resolve(),
      verifyRegistryAccess: async () => {
        events.push("public");
      },
      verifySourceLabel: async (image) => {
        sourceChecks.push(image);
      },
      getRuntimeFingerprint: async () => "same",
      writeDeliveryMetadata: async () => {
        events.push("delivery");
      },
      writeText: async () => {
        events.push("outcomes");
      },
    },
  );
  expect(sourceChecks).toEqual([]);
  expect(events).toEqual(["public", "delivery", "outcomes"]);
});

test("refresh qualifies infrastructure at its exact digest and ordinary Starlight pushes tag changed candidates", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const smoked: string[] = [];
  const commands: string[][] = [];
  const catalog = qualifiedInventory([
    { name: "shepherdjerred/redlib", value: `2.0.0-1@${pinned}` },
    { name: "shepherdjerred/starlight-karma-bot", value: `2.0.0-1@${pinned}` },
  ]);
  const dependencies = {
    executor: async (command: readonly string[]) => {
      commands.push([...command]);
      return commandResult();
    },
    environment: {},
    readRetainableImages: async () => catalog,
    getManifestDigest: async () => digest,
    verifyPrivateRepositories: () => Promise.resolve(),
    verifyRegistryAccess: () => Promise.resolve(),
    verifySourceLabel: () => Promise.resolve(),
    getRuntimeFingerprint: async (image: string) =>
      image.endsWith(pinned) ? "old" : "new",
    smokeCandidate: async (target: string, image: string) => {
      smoked.push(`${target}:${image}`);
    },
    writeDeliveryMetadata: () => Promise.resolve(),
    writeText: () => Promise.resolve(),
  };
  const common = {
    commit: "commit",
    buildNumber: "42",
    contractHash: "contract",
  };
  await pushImages(
    {
      ...common,
      targets: ["redlib"],
      refresh: true,
      candidateId: "refresh-42",
    },
    dependencies,
  );
  await pushImages(
    { ...common, targets: ["starlight-karma-bot"] },
    dependencies,
  );
  expect(smoked).toEqual([
    `redlib:docker.io/shepherdjerred/redlib@${digest}`,
    `starlight-karma-bot:docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
  ]);
  expect(commands.filter((command) => command.includes("imagetools"))).toEqual([
    [
      "docker",
      "buildx",
      "imagetools",
      "create",
      "--tag",
      "docker.io/shepherdjerred/starlight-karma-bot:2.0.0-42",
      `docker.io/shepherdjerred/starlight-karma-bot@${digest}`,
    ],
  ]);
});

test("retains every qualified original when no selected candidate changed content", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const catalog = qualifiedInventory([
    { name: "shepherdjerred/streambot", value: `2.0.0-1@${pinned}` },
    { name: "shepherdjerred/scout-for-lol", value: `2.0.0-2@${pinned}` },
    { name: "shepherdjerred/starlight-karma-bot", value: `2.0.0-3@${pinned}` },
  ]);
  const deliveryWrites: {
    digests: Readonly<Record<string, string>>;
    retained: readonly ArtifactVersion[];
  }[] = [];
  const tagged: string[][] = [];
  const smoked: string[] = [];
  const outcomes: { path: string; contents: string }[] = [];

  await pushImages(
    {
      targets: ["scout-for-lol", "starlight-karma-bot"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
    },
    {
      executor: async (command) => {
        if (command.includes("imagetools")) tagged.push([...command]);
        return commandResult();
      },
      environment: {},
      readRetainableImages: async () => catalog,
      getManifestDigest: async () => digest,
      verifyPrivateRepositories: () => Promise.resolve(),
      verifyRegistryAccess: () => Promise.resolve(),
      verifySourceLabel: () => Promise.resolve(),
      smokeCandidate: async (target) => {
        smoked.push(target);
      },
      getRuntimeFingerprint: async () => "same",
      writeDeliveryMetadata: async (digests, retained) => {
        deliveryWrites.push({ digests, retained });
      },
      writeText: async (path, contents) => {
        outcomes.push({ path, contents });
      },
    },
  );

  // A discarded duplicate is never pulled back for an exact-digest smoke.
  expect(smoked).toEqual([]);
  // Nothing new for Delivery: unbuilt originals come first, then the
  // content-unchanged originals in target order.
  expect(deliveryWrites).toEqual([
    {
      digests: {},
      retained: [
        catalog.get("streambot"),
        catalog.get("scout-for-lol"),
        catalog.get("starlight-karma-bot"),
      ],
    },
  ]);
  expect(deliveryWrites[0]?.retained.map((entry) => entry.id)).toEqual([
    "original/streambot",
    "original/scout-for-lol",
    "original/starlight-karma-bot",
  ]);
  // The Starlight version tag only ever names a freshly published candidate.
  expect(tagged).toEqual([]);
  expect(JSON.parse(outcomes[0]?.contents ?? "")).toEqual([
    { image: "scout-for-lol", outcome: "content-unchanged" },
    { image: "starlight-karma-bot", outcome: "content-unchanged" },
  ]);
});

test("a changed exact-smoke harness boots every retained application original", async () => {
  const digest = `sha256:${"b".repeat(64)}`;
  const pinned = `sha256:${"a".repeat(64)}`;
  const catalog = qualifiedInventory([
    { name: "shepherdjerred/streambot", value: `2.0.0-1@${pinned}` },
    { name: "shepherdjerred/scout-for-lol", value: `2.0.0-2@${pinned}` },
    { name: "shepherdjerred/redlib", value: `2.0.0-3@${pinned}` },
  ]);
  const smoked: string[] = [];
  const deliveryWrites: {
    digests: Readonly<Record<string, string>>;
    retained: readonly ArtifactVersion[];
  }[] = [];

  await pushImages(
    {
      targets: ["streambot", "scout-for-lol", "redlib"],
      commit: "commit",
      buildNumber: "42",
      contractHash: "contract",
      exactHarnessChanged: true,
    },
    {
      executor: async () => commandResult(),
      environment: {},
      readRetainableImages: async () => catalog,
      getManifestDigest: async () => digest,
      verifyPrivateRepositories: () => Promise.resolve(),
      verifyRegistryAccess: () => Promise.resolve(),
      verifySourceLabel: () => Promise.resolve(),
      // streambot changed; scout and redlib rebuilt byte-identical runtimes.
      getRuntimeFingerprint: async (image) =>
        image.includes("streambot") && image.endsWith(digest) ? "new" : "same",
      smokeCandidate: async (target, image) => {
        smoked.push(`${target}:${image}`);
      },
      writeDeliveryMetadata: async (digests, retained) => {
        deliveryWrites.push({ digests, retained });
      },
      writeText: () => Promise.resolve(),
    },
  );

  // The changed candidate and the retained application original both meet
  // the new harness; infrastructure has no exact-digest smoke.
  expect(smoked).toEqual([
    `streambot:docker.io/shepherdjerred/streambot@${digest}`,
    `scout-for-lol:docker.io/shepherdjerred/scout-for-lol@${pinned}`,
  ]);
  expect(deliveryWrites).toEqual([
    {
      digests: { "shepherdjerred/streambot": digest },
      retained: [catalog.get("scout-for-lol"), catalog.get("redlib")],
    },
  ]);
});

test("detects an exact-smoke harness change from the selection diff", async () => {
  const directory = await mkdtemp(nodePath.join(tmpdir(), "exact-harness-"));
  try {
    const report = nodePath.join(directory, "report.json");
    // A fallback build has no diff, so the harness must be proven.
    expect(
      await exactSmokeHarnessChanged("selector failed", `${report}.missing`),
    ).toBe(true);
    for (const path of EXACT_SMOKE_HARNESS) {
      await Bun.write(report, JSON.stringify({ changedPaths: [path] }));
      expect(await exactSmokeHarnessChanged("", report), path).toBe(true);
    }
    await Bun.write(
      report,
      JSON.stringify({
        changedPaths: ["ci/scripts/images/smoke-app-in-image.ts"],
      }),
    );
    expect(await exactSmokeHarnessChanged("", report)).toBe(false);
    await Bun.write(report, JSON.stringify({ targets: {} }));
    await expect(exactSmokeHarnessChanged("", report)).rejects.toThrow(
      "must list changedPaths",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("writes a deterministic full-build fallback report", async () => {
  const writes: { path: string; contents: string }[] = [];

  await writeFallbackReport(
    ["streambot", "scout-for-lol"],
    "selector failed",
    async (path, contents) => {
      writes.push({ path, contents });
    },
  );

  expect(writes[0]?.path).toBe("image-selection-report.json");
  expect(JSON.parse(writes[0]?.contents ?? "")).toEqual({
    base: null,
    changedPaths: [],
    mode: "all",
    globalReason: "selector failed",
    targets: {
      streambot: ["selector failed"],
      "scout-for-lol": ["selector failed"],
    },
  });
});

test("selectedTargets prunes targets already built at a newer retainable revision on push", async () => {
  const baseRev = "1".repeat(40);
  const artifactRev = "2".repeat(40);
  const headRev = "3".repeat(40);
  const pinned = `sha256:${"a".repeat(64)}`;
  const originals = qualifiedInventory([
    {
      name: "shepherdjerred/temporal-worker",
      value: `2.0.0-10@${pinned}`,
      sourceRevision: artifactRev,
    },
  ]);
  const executor: CommandExecutor = async (command) => {
    if (command.includes("--base") && command.includes(baseRev)) {
      return commandResult(0, '["arcade","temporal-worker"]\n');
    }
    if (command.includes("--base") && command.includes(artifactRev)) {
      return commandResult(0, '["arcade"]\n');
    }
    return commandResult();
  };

  expect(
    await selectedTargets(
      { affected: false, push: true, originals },
      headRev,
      executor,
      async () => baseRev,
    ),
  ).toEqual({ targets: ["arcade"], fallbackReason: "" });
});
