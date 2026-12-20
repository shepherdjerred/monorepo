/**
 * Builds repository-owned OpenTofu providers (`"local": true` in
 * `src/tofu/provider-versions.json`) into a throwaway filesystem mirror.
 * Unpublished providers are never queried from a registry; both stack runs and
 * the cdktn binding generator install them from this mirror via
 * `TF_CLI_CONFIG_FILE`.
 */
import path from "node:path";
import { mkdir, mkdtemp } from "node:fs/promises";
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

export function localProviderBinaryName(pin: LocalProviderPin): string {
  const type = pin.source.split("/").at(-1) ?? pin.source;
  return `terraform-provider-${type}_v${pin.version}`;
}

/**
 * Compiles the requested repository-owned providers (or all `"local": true`
 * providers when `sources` is omitted) at their pinned versions and points
 * `TF_CLI_CONFIG_FILE` in `env` at a CLI configuration that serves them from a
 * single filesystem mirror. Returns the temporary root the caller removes when
 * OpenTofu is done.
 */
export async function prepareLocalProviders(
  env: Record<string, string>,
  options?: {
    sources?: readonly string[];
    pinsFile?: string;
    repoRoot?: string;
  },
): Promise<string> {
  const repoRoot = options?.repoRoot ?? REPOSITORY_ROOT;
  const pins =
    options?.sources === undefined
      ? await localProviderPins(options?.pinsFile)
      : await Promise.all(
          options.sources.map((source) =>
            localProviderPin(source, options.pinsFile),
          ),
        );
  if (pins.length === 0) {
    throw new Error("No local providers requested or pinned");
  }

  const goEnv = await resolveGoToolchainEnv(env, { repoRoot });
  const baseTempDir =
    goEnv["TMPDIR"] !== undefined && goEnv["TMPDIR"] !== ""
      ? goEnv["TMPDIR"]
      : tmpdir();
  const temporaryRoot = await mkdtemp(
    path.join(baseTempDir, "local-providers-"),
  );

  const addresses: string[] = [];
  for (const pin of pins) {
    const providerSource = path.resolve(repoRoot, pin.localPackage);
    const address = providerAddress(pin);
    addresses.push(address);
    const goos = await output(["go", "env", "GOOS"], goEnv, providerSource);
    const goarch = await output(["go", "env", "GOARCH"], goEnv, providerSource);
    const binarySuffix = goos === "windows" ? ".exe" : "";
    const mirror = `${temporaryRoot}/mirror/${address}/${pin.version}/${goos}_${goarch}`;
    await mkdir(mirror, { recursive: true });
    await run(
      [
        "go",
        "build",
        "-trimpath",
        "-buildvcs=false",
        "-o",
        `${mirror}/${localProviderBinaryName(pin)}${binarySuffix}`,
        ".",
      ],
      { env: goEnv, inheritEnv: false, cwd: providerSource },
    );
  }

  const cliConfig = `${temporaryRoot}/tofu.tfrc`;
  await Bun.write(
    cliConfig,
    localProvidersInstallationConfig(`${temporaryRoot}/mirror`, addresses),
  );
  env["TF_CLI_CONFIG_FILE"] = cliConfig;
  return temporaryRoot;
}
