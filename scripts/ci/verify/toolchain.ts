import { createHash } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pageDateEnvironment } from "./page-dates.ts";
import {
  closurePackageKeys,
  parseLockfile,
  resolvePackageKey,
} from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";

const SHARED = "VERIFY_SHARED_TOOLS_SHA256";
const ENGINES = "@shepherdjerred/script-kit#ensure-prisma-engines";
const ENGINE_KEY = "VERIFY_PRISMA_ENGINES_SHA256";
const LOCK = "$TURBO_ROOT$/bun.lock";
const Turbo = z.looseObject({
  globalDependencies: z.array(z.string()),
  globalEnv: z.array(z.string()).optional(),
  tasks: z.looseObject({
    [ENGINES]: z.looseObject({
      cache: z.literal(false),
      inputs: z.array(z.string()),
      env: z.array(z.string()).optional(),
    }),
  }),
});
const Mise = z.looseObject({ tools: z.record(z.string(), z.unknown()) });

// Only tools with audited consumers belong here. New tools and all other
// settings are global by construction. Keep the raw text outside these version
// literals too: some pin checks use regexes, so even whitespace can matter.
const SCOPED = [
  {
    env: "VERIFY_GRADLE_SHA256",
    pins: ["gradle"],
    workspace: "packages/the-storm",
    task: "build",
    command: /\bgradle\b/u,
  },
  {
    env: "VERIFY_CHEZMOI_SHA256",
    pins: ["chezmoi"],
    workspace: "packages/dotfiles",
    task: "test:ci",
    command: /\bchezmoi\b/u,
  },
  {
    env: "VERIFY_PHP_SHA256",
    pins: ["github:composer/composer", "github:php/frankenphp"],
    workspace: "packages/storm-forum",
    task: "lint",
    command: /\b(?:composer|frankenphp)\b/u,
  },
] as const;

function digest(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

/** Setup walks every installed engine, including nested versions. Start the
 * lockfile walk at those exact keys, then follow Bun's nested resolution
 * order for each of their dependencies. Include all global resolution rules. */
export function prismaEngineDigest(text: string): string {
  const lock = parseLockfile(text);
  const deps: Record<string, { spec: string; required: boolean }> = {};
  for (const [key, entry] of lock.packages) {
    if (!entry.id.startsWith("@prisma/engines@")) continue;
    deps[key] = { spec: entry.id, required: true };
    // The setup script also requires this module directly from each engine.
    const fetch = resolvePackageKey("@prisma/fetch-engine", key, lock.packages);
    if (fetch === null)
      throw new Error(`Missing @prisma/fetch-engine for ${key}`);
    deps[fetch] = { spec: "@prisma/fetch-engine", required: true };
  }
  if (Object.keys(deps).length === 0)
    throw new Error("Missing Prisma engines in bun.lock");
  // An empty parent starts resolution at the supplied key, even when a
  // workspace has a different installation of the same package.
  const workspaces = new Map([["", { name: "", deps }]]);
  const keys = closurePackageKeys([""], { ...lock, workspaces }, true);
  if (keys === null) throw new Error("Missing Prisma engine resolution root");
  const packages = [...keys].sort().map((key) => {
    const entry = lock.packages.get(key);
    if (entry === undefined || entry.integrity === "")
      throw new Error(`Missing integrity for ${key}`);
    return [key, entry];
  });
  return digest([lock.sentinel, packages]);
}

const scopedPins = new Set<string>(SCOPED.flatMap(({ pins }) => [...pins]));

function sharedInputs({ tools, ...settings }: z.infer<typeof Mise>) {
  return [
    settings,
    Object.entries(tools).filter(([pin]) => !scopedPins.has(pin)),
  ];
}

export function toolchainHashes(toml: string, lockfile: string) {
  const config = Mise.parse(Bun.TOML.parse(toml));
  const lock = Mise.parse(Bun.TOML.parse(lockfile));
  const environment: Record<string, string> = {};
  for (const { env, pins } of SCOPED) {
    environment[env] = digest(
      pins.map((pin) => {
        const request = config.tools[pin];
        const locked = lock.tools[pin];
        if (request === undefined || locked === undefined)
          throw new Error(
            `Missing scoped mise tool or lock entry: ${pin}. Run bun run mise-lock-sync.`,
          );
        return [pin, request, locked];
      }),
    );
  }
  // Mask only the exact forms in .mise.toml. A changed spelling or a new
  // option invalidates every task until its impact has been reviewed.
  const shape = toml.replaceAll(
    /^((?:gradle|chezmoi) = |"github:(?:composer\/composer|php\/frankenphp)" = \{ version = )"[\d.]+"/gmu,
    '$1""',
  );
  environment[SHARED] = digest([
    sharedInputs(config),
    sharedInputs(lock),
    shape,
  ]);
  return environment;
}

const EXTRA_CONSUMERS = [
  {
    workspace: "packages/homelab/src/cdk8s",
    task: "test:ci:argo-applications",
    env: "VERIFY_GRADLE_SHA256",
  },
  {
    workspace: ".",
    task: "//#check-chezmoi-templates",
    env: "VERIFY_CHEZMOI_SHA256",
  },
] as const;

/** Refuse new direct consumers until their Turbo inputs have been reviewed. */
export function checkToolCommands(directory: string, commands: string): void {
  for (const { workspace, command, env } of SCOPED) {
    const allowed =
      directory === workspace ||
      EXTRA_CONSUMERS.some(
        (consumer) => consumer.env === env && consumer.workspace === directory,
      );
    if (!allowed && command.test(commands))
      throw new Error(
        `${directory} uses a scoped mise tool. Review its ${env} input in scripts/ci/verify/toolchain.ts.`,
      );
  }
}

const PackageTurbo = z.object({
  tasks: z.record(
    z.string(),
    z.object({ env: z.array(z.string()).optional() }),
  ),
});

async function checkConsumers(root: string) {
  const manifest = z
    .object({ workspaces: z.array(z.string()) })
    .parse(await Bun.file(path.join(root, "package.json")).json());
  const consumers = [...SCOPED, ...EXTRA_CONSUMERS];
  await Promise.all([
    ...consumers.map(async ({ workspace, task, env }) => {
      const source = await Bun.file(
        path.join(root, workspace, "turbo.json"),
      ).text();
      const config = PackageTurbo.parse(Bun.JSONC.parse(source));
      if (config.tasks[task]?.env?.includes(env) !== true)
        throw new Error(`${workspace}#${task} must hash ${env}`);
    }),
    ...[".", ...manifest.workspaces].map(async (directory) => {
      const pkg = z
        .object({ scripts: z.record(z.string(), z.string()).optional() })
        .parse(
          await Bun.file(path.join(root, directory, "package.json")).json(),
        );
      const tests = Bun.file(path.join(root, directory, "ci-tests.json"));
      checkToolCommands(directory, Object.values(pkg.scripts ?? {}).join("\n"));
      if (await tests.exists())
        checkToolCommands(directory, await tests.text());
    }),
  ]);
}

/** Verify and browser CI compute these hashes before each Turbo invocation.
 * Standalone Turbo keeps the conservative global .mise.toml input. */
export async function verifyToolchain(root: string) {
  const [source, toml, lockfile, bunLock] = await Promise.all([
    Bun.file(path.join(root, "turbo.json")).text(),
    Bun.file(path.join(root, ".mise.toml")).text(),
    Bun.file(path.join(root, "mise.lock")).text(),
    Bun.file(path.join(root, "bun.lock")).text(),
    checkConsumers(root),
  ]);
  const config = Turbo.parse(Bun.JSONC.parse(source));
  if (!config.globalDependencies.includes(".mise.toml"))
    throw new Error("Standalone Turbo must hash .mise.toml globally");
  config.globalDependencies = config.globalDependencies.filter(
    (file) => file !== ".mise.toml",
  );
  config.globalEnv = [...(config.globalEnv ?? []), SHARED];
  const environment = toolchainHashes(toml, lockfile);
  Object.assign(environment, await pageDateEnvironment(root));
  const setup = config.tasks[ENGINES];
  if (!setup.inputs.includes(LOCK))
    throw new Error("Standalone Prisma setup must hash bun.lock");
  setup.inputs = setup.inputs.filter((file) => file !== LOCK);
  setup.env = [...(setup.env ?? []), ENGINE_KEY];
  environment[ENGINE_KEY] = prismaEngineDigest(bunLock);
  const file = path.join(root, ".turbo", `verify-${crypto.randomUUID()}.json`);
  await Bun.write(file, JSON.stringify(config));
  return {
    configArgument: `--root-turbo-json=${file}`,
    environment,
    [Symbol.asyncDispose]: () => unlink(file),
  };
}
