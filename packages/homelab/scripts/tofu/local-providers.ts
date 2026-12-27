/**
 * Builds repository-owned OpenTofu providers (`"local": true` in
 * `src/tofu/provider-versions.json`) either into a `dev_overrides` directory
 * (for stack `validate`/`plan`/`apply` runs so registry providers remain
 * verified against `.terraform.lock.hcl`) or into a throwaway filesystem mirror
 * (for `cdktn get` schema discovery). Unpublished providers are never queried
 * from a registry; both modes wire them through `TF_CLI_CONFIG_FILE`.
 */
import path from "node:path";
import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { z } from "zod";
import { run, runAllowExit } from "@shepherdjerred/root-scripts/lib/run.ts";
import {
  loadProviderPins,
  providerAddress,
  type ProviderPin,
} from "./provider-versions.ts";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../../../..");
const MISE_TOML_PATH = path.join(REPOSITORY_ROOT, ".mise.toml");

const MiseGoSchema = z.object({
  tools: z.object({
    go: z.string().min(1),
  }),
});

const RequiredProviderEntrySchema = z.looseObject({
  source: z.string().optional(),
});

const TofuMainJsonSchema = z.looseObject({
  terraform: z
    .looseObject({
      required_providers: z
        .record(z.string(), RequiredProviderEntrySchema)
        .optional(),
    })
    .optional(),
  variable: z.record(z.string(), z.unknown()).optional(),
});

export type LocalProviderMode = "filesystem_mirror" | "dev_overrides";

export type LocalProviderPin = ProviderPin & {
  local: true;
  localPackage: string;
};

export async function pinnedGoVersion(
  miseTomlPath = MISE_TOML_PATH,
): Promise<string> {
  const parsed = MiseGoSchema.parse(
    Bun.TOML.parse(await Bun.file(miseTomlPath).text()),
  );
  return `go${parsed.tools.go}`;
}

export async function localProviderPins(
  pinsFile?: string,
): Promise<LocalProviderPin[]> {
  const pins = await loadProviderPins(pinsFile);
  return pins.flatMap((pin) =>
    pin.local === true && pin.localPackage !== undefined
      ? [{ ...pin, local: true as const, localPackage: pin.localPackage }]
      : [],
  );
}

export async function localProviderPin(
  source: string,
  pinsFile?: string,
): Promise<LocalProviderPin> {
  const pins = await localProviderPins(pinsFile);
  const pin = pins.find((candidate) => candidate.source === source);
  if (pin === undefined) {
    throw new Error(
      `src/tofu/provider-versions.json does not pin local provider ${source}`,
    );
  }
  return pin;
}

async function output(
  command: string[],
  env: Record<string, string>,
  cwd?: string,
): Promise<string> {
  const result = await run(command, {
    env,
    inheritEnv: false,
    capture: true,
    echoCapturedStdout: false,
    ...(cwd === undefined ? {} : { cwd }),
  });
  return result.stdout.trim();
}

async function probeMiseGoPath(
  env: Record<string, string>,
  repoRoot: string,
): Promise<string | undefined> {
  const miseDataDir = Bun.env["MISE_DATA_DIR"];
  const probeEnv =
    miseDataDir !== undefined && env["MISE_DATA_DIR"] === undefined
      ? { ...env, MISE_DATA_DIR: miseDataDir }
      : env;
  try {
    const result = await runAllowExit(["mise", "which", "go"], {
      cwd: repoRoot,
      env: probeEnv,
      inheritEnv: false,
      capture: true,
      echoCapturedStdout: false,
    });
    const candidate = result.stdout.trim();
    return candidate !== "" && result.exitCode === 0 ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/** Preserve Windows' `Path` spelling rather than creating a conflicting `PATH`. */
export function prependGoPath(
  env: Record<string, string>,
  goBinDir: string,
): void {
  const pathKey =
    Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const existingPath = env[pathKey] ?? "";
  env[pathKey] =
    existingPath === ""
      ? goBinDir
      : `${goBinDir}${path.delimiter}${existingPath}`;
}

/**
 * Resolves an isolated Go toolchain environment matching `.mise.toml`:
 * strips stale `GOROOT`, prepends `mise which go`'s directory when `mise` is
 * available, and verifies `go env GOVERSION` equals the repository pin.
 */
export async function resolveGoToolchainEnv(
  env: Record<string, string>,
  options?: {
    repoRoot?: string;
    expectedGoVersion?: string;
    providerLabel?: string;
  },
): Promise<Record<string, string>> {
  const repoRoot = options?.repoRoot ?? REPOSITORY_ROOT;
  const resolved: Record<string, string> = { ...env };
  delete resolved["GOROOT"];

  const miseGo = await probeMiseGoPath(resolved, repoRoot);
  if (miseGo !== undefined) {
    prependGoPath(resolved, path.dirname(miseGo));
  }

  const expectedVersion =
    options?.expectedGoVersion ??
    (await pinnedGoVersion(path.join(repoRoot, ".mise.toml")));
  const actualVersion = await output(["go", "env", "GOVERSION"], resolved);
  if (actualVersion !== expectedVersion) {
    const label = options?.providerLabel ?? "local OpenTofu";
    throw new Error(
      `Go toolchain version mismatch for ${label} provider: resolved ${actualVersion || "<empty>"}, expected ${expectedVersion} from .mise.toml`,
    );
  }
  return resolved;
}

/** Unpublished local providers must never be resolved through a registry. */
export function localProvidersInstallationConfig(
  mirrorRoot: string,
  addresses: readonly string[],
): string {
  const unique = [...new Set(addresses)].toSorted();
  const formatted = unique.map((address) => JSON.stringify(address)).join(", ");
  return `provider_installation {\n  filesystem_mirror {\n    path = ${JSON.stringify(mirrorRoot)}\n    include = [${formatted}]\n  }\n  direct {\n    exclude = [${formatted}]\n  }\n}\n`;
}

/**
 * Renders an OpenTofu `dev_overrides` CLI configuration mapping each local
 * provider's full registry address to its compiled binary directory while
 * keeping `direct {}` enabled for registry-backed providers.
 */
export function localProvidersDevOverridesConfig(
  overrides: Readonly<Record<string, string>>,
): string {
  const entries = Object.entries(overrides)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(
      ([address, directory]) =>
        `    ${JSON.stringify(address)} = ${JSON.stringify(directory)}`,
    )
    .join("\n");
  return `provider_installation {\n  dev_overrides {\n${entries}\n  }\n  direct {}\n}\n`;
}

export function localProviderBinaryName(pin: LocalProviderPin): string {
  const type = pin.source.split("/").at(-1) ?? pin.source;
  return `terraform-provider-${type}_v${pin.version}`;
}

export function localProviderDevBinaryName(pin: LocalProviderPin): string {
  const type = pin.source.split("/").at(-1) ?? pin.source;
  return `terraform-provider-${type}`;
}

/**
 * Builds a throwaway init directory mirroring `stackDir`'s `terraform` and
 * `variable` blocks with the local provider stripped from `required_providers`,
 * plus a copy of `.terraform.lock.hcl` when present. OpenTofu's `tofu init`
 * ignores `dev_overrides`, so running `tofu init -lockfile=readonly` against
 * this directory verifies and installs registry providers into `TF_DATA_DIR`
 * (and initializes any backend) without querying a registry for the local
 * provider or mutating the stack's lockfile.
 */
export async function prepareRegistryInitDirectory(
  stackDir: string,
  localSource: string,
  baseTempDir?: string,
): Promise<{
  initDir: string;
  hasRegistryProviders: boolean;
  hasLockfile: boolean;
}> {
  const parsed = TofuMainJsonSchema.parse(
    await Bun.file(path.join(stackDir, "main.tf.json")).json(),
  );
  const localSources = new Set([
    localSource,
    `registry.opentofu.org/${localSource}`,
  ]);
  const registryProviders = Object.fromEntries(
    Object.entries(parsed.terraform?.required_providers ?? {}).filter(
      ([, entry]) =>
        entry.source === undefined || !localSources.has(entry.source),
    ),
  );
  const parent =
    baseTempDir !== undefined && baseTempDir !== "" ? baseTempDir : tmpdir();
  const initDir = await mkdtemp(path.join(parent, "tofu-registry-init-"));
  await Bun.write(
    path.join(initDir, "main.tf.json"),
    JSON.stringify({
      ...(parsed.terraform === undefined
        ? {}
        : {
            terraform: {
              ...parsed.terraform,
              required_providers: registryProviders,
            },
          }),
      ...(parsed.variable === undefined ? {} : { variable: parsed.variable }),
    }),
  );
  const lockFile = Bun.file(path.join(stackDir, ".terraform.lock.hcl"));
  const hasLockfile = await lockFile.exists();
  if (hasLockfile) {
    await Bun.write(
      path.join(initDir, ".terraform.lock.hcl"),
      await lockFile.text(),
    );
  }
  return {
    initDir,
    hasRegistryProviders: Object.keys(registryProviders).length > 0,
    hasLockfile,
  };
}

async function buildLocalProviderBinary(params: {
  pin: LocalProviderPin;
  repoRoot: string;
  mode: LocalProviderMode;
  alsoStageMirror: boolean;
  temporaryRoot: string;
  devDir: string;
  goEnv: Record<string, string>;
}): Promise<{ address: string; devOverrideDir?: string }> {
  const { pin, repoRoot, mode, alsoStageMirror, temporaryRoot, devDir, goEnv } =
    params;
  const providerSource = path.resolve(repoRoot, pin.localPackage);
  const address = providerAddress(pin);
  const goos = await output(["go", "env", "GOOS"], goEnv, providerSource);
  const goarch = await output(["go", "env", "GOARCH"], goEnv, providerSource);
  const binarySuffix = goos === "windows" ? ".exe" : "";
  const isDev = mode === "dev_overrides";
  const mirrorDirectory = `${temporaryRoot}/mirror/${address}/${pin.version}/${goos}_${goarch}`;
  const outputDirectory = isDev ? devDir : mirrorDirectory;
  const binaryName = isDev
    ? localProviderDevBinaryName(pin)
    : localProviderBinaryName(pin);
  const builtBinary = path.join(
    outputDirectory,
    `${binaryName}${binarySuffix}`,
  );
  await mkdir(outputDirectory, { recursive: true });
  await run(
    ["go", "build", "-trimpath", "-buildvcs=false", "-o", builtBinary, "."],
    { env: goEnv, inheritEnv: false, cwd: providerSource },
  );
  if (isDev && alsoStageMirror) {
    await mkdir(mirrorDirectory, { recursive: true });
    await copyFile(
      builtBinary,
      path.join(
        mirrorDirectory,
        `${localProviderBinaryName(pin)}${binarySuffix}`,
      ),
    );
  }
  return isDev ? { address, devOverrideDir: devDir } : { address };
}

async function writeLocalProviderCliConfigs(params: {
  temporaryRoot: string;
  mode: LocalProviderMode;
  alsoStageMirror: boolean;
  addresses: readonly string[];
  devOverrides: Readonly<Record<string, string>>;
}): Promise<string> {
  const { temporaryRoot, mode, alsoStageMirror, addresses, devOverrides } =
    params;
  const cliConfig = `${temporaryRoot}/tofu.tfrc`;
  await Bun.write(
    cliConfig,
    mode === "dev_overrides"
      ? localProvidersDevOverridesConfig(devOverrides)
      : localProvidersInstallationConfig(`${temporaryRoot}/mirror`, addresses),
  );
  if (mode === "dev_overrides" && alsoStageMirror) {
    await Bun.write(
      `${temporaryRoot}/tofu-mirror.tfrc`,
      localProvidersInstallationConfig(`${temporaryRoot}/mirror`, addresses),
    );
  }
  return cliConfig;
}

/**
 * Compiles pinned local providers into a temporary directory and points
 * `TF_CLI_CONFIG_FILE` at either a `filesystem_mirror` or `dev_overrides`
 * configuration. Returns the temporary root the caller removes when OpenTofu
 * is done.
 */
export async function prepareLocalProviders(
  env: Record<string, string>,
  options?: {
    sources?: readonly string[];
    pinsFile?: string;
    repoRoot?: string;
    mode?: LocalProviderMode;
    alsoStageMirror?: boolean;
  },
): Promise<string> {
  const repoRoot = options?.repoRoot ?? REPOSITORY_ROOT;
  const mode = options?.mode ?? "filesystem_mirror";
  const alsoStageMirror = options?.alsoStageMirror ?? false;
  const pins =
    options?.sources === undefined
      ? await localProviderPins(options?.pinsFile)
      : await Promise.all(
          options.sources.map((s) => localProviderPin(s, options.pinsFile)),
        );
  if (pins.length === 0)
    throw new Error("No local providers requested or pinned");

  const goEnv = await resolveGoToolchainEnv(env, { repoRoot });
  const envTmp = goEnv["TMPDIR"];
  const baseTempDir = envTmp !== undefined && envTmp !== "" ? envTmp : tmpdir();
  const temporaryRoot = await mkdtemp(
    path.join(baseTempDir, "local-providers-"),
  );
  const devDir = path.join(temporaryRoot, "dev");
  const addresses: string[] = [];
  const devOverrides: Record<string, string> = {};
  for (const pin of pins) {
    const built = await buildLocalProviderBinary({
      pin,
      repoRoot,
      mode,
      alsoStageMirror,
      temporaryRoot,
      devDir,
      goEnv,
    });
    addresses.push(built.address);
    if (built.devOverrideDir !== undefined) {
      devOverrides[built.address] = built.devOverrideDir;
    }
  }

  env["TF_CLI_CONFIG_FILE"] = await writeLocalProviderCliConfigs({
    temporaryRoot,
    mode,
    alsoStageMirror,
    addresses,
    devOverrides,
  });
  return temporaryRoot;
}
