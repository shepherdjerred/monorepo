#!/usr/bin/env bun
/**
 * Generates TypeScript provider bindings into `generated/` for every provider
 * `packages/homelab/src/tofu/provider-versions.json` marks `"bindings": true`,
 * at exactly the version pinned there.
 *
 * `cdktn get` asks OpenTofu for each provider's schema, so it needs `tofu`
 * and registry access. The CLI itself runs under Node: under Bun its Node
 * version preflight fails ("Node.js version could not be determined").
 * Synthesis never needs the CLI or Node; see `synth.ts`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareLocalProviders } from "homelab/scripts/tofu/local-providers.ts";
import {
  loadProviderPins,
  providerAddress,
} from "homelab/scripts/tofu/provider-versions.ts";
import type { ProviderPin } from "homelab/scripts/tofu/provider-versions.ts";
import { OPENTOFU_TARGET_VERSION } from "#src/homelab-stack.ts";

const root = path.resolve(import.meta.dir, "..");
const generated = path.join(root, "generated");

const DEFAULT_REGISTRY = "registry.opentofu.org";

export function resolvePinnedTofuExecutable(
  options: {
    readonly cwd?: string | undefined;
    readonly runMiseWhich?: ((cwd: string) => string | null) | undefined;
    readonly whichTofu?: (() => string | null) | undefined;
  } = {},
): string {
  const cwd = options.cwd ?? root;
  const fromMise =
    options.runMiseWhich === undefined
      ? (() => {
          try {
            const res = Bun.spawnSync(["mise", "which", "tofu"], {
              cwd,
              stdout: "pipe",
              stderr: "ignore",
              windowsHide: true,
            });
            const resolved = res.stdout.toString().trim();
            return res.exitCode === 0 && resolved.length > 0 ? resolved : null;
          } catch {
            return null;
          }
        })()
      : options.runMiseWhich(cwd);
  if (fromMise !== null && fromMise.length > 0) {
    return fromMise;
  }
  const fromPath =
    options.whichTofu === undefined ? Bun.which("tofu") : options.whichTofu();
  return fromPath !== null && fromPath.length > 0 ? fromPath : "tofu";
}

/**
 * Prepends the resolved OpenTofu directory to the active PATH key (preserving
 * Windows `Path` casing so duplicate `PATH`/`Path` entries never shadow it)
 * and points `TERRAFORM_BINARY_NAME` at the concrete binary so `cdktn get`
 * running inside a temp directory outside the repository never falls back to
 * an unconfigured `mise` shim.
 */
export function buildCdktnGetEnvironment(
  baseEnv: Readonly<Record<string, string | undefined>>,
  tofuExecutable: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const entries = new Map<string, string>();
  for (const [name, value] of Object.entries(baseEnv)) {
    if (value !== undefined) {
      entries.set(name, value);
    }
  }
  const pathModule = platform === "win32" ? path.win32 : path.posix;
  const pathDelimiter = platform === "win32" ? ";" : ":";
  if (pathModule.isAbsolute(tofuExecutable)) {
    const tofuDir = pathModule.dirname(tofuExecutable);
    const existingPathKeys = [...entries.keys()].filter(
      (key) => key.toLowerCase() === "path",
    );
    const primaryKey = existingPathKeys[0] ?? "PATH";
    const existingValue = entries.get(primaryKey) ?? "";
    const updatedPath =
      existingValue.length > 0
        ? `${tofuDir}${pathDelimiter}${existingValue}`
        : tofuDir;
    for (const key of existingPathKeys) {
      entries.delete(key);
    }
    entries.set(primaryKey, updatedPath);
  }
  entries.set("TERRAFORM_BINARY_NAME", tofuExecutable);
  entries.set("CHECKPOINT_DISABLE", "1");
  entries.set("CI", "1");
  return Object.fromEntries(entries);
}

/**
 * One `terraformProviders` entry of the `cdktf.json` handed to `cdktn get`.
 * The source becomes the stack's `required_providers` source verbatim, so a
 * provider from OpenTofu's default registry keeps the bare `namespace/type`
 * the stacks have always declared, and only another registry is spelled out.
 */
export function bindingSpecification(pin: ProviderPin): {
  name: string;
  source: string;
  version: string;
} {
  const type = pin.source.split("/").at(-1) ?? pin.source;
  return {
    name: pin.bindingsName ?? type,
    source:
      new URL(pin.registryUrl).host === DEFAULT_REGISTRY
        ? pin.source
        : providerAddress(pin),
    version: pin.version,
  };
}

async function generate(): Promise<void> {
  const allPins = await loadProviderPins();
  const pins = allPins.filter((pin) => pin.bindings === true);
  if (pins.length === 0) throw new Error("no provider has bindings enabled");
  const workdir = await mkdtemp(path.join(tmpdir(), "cdktn-get-"));
  const tofuExecutable = resolvePinnedTofuExecutable({ cwd: root });
  const env = buildCdktnGetEnvironment(Bun.env, tofuExecutable);
  let localProviderRoot: string | undefined;
  try {
    if (pins.some((pin) => pin.local === true)) {
      // Repository-owned providers are served from one shared filesystem mirror.
      localProviderRoot = await prepareLocalProviders(env);
    }
    await Bun.write(
      path.join(workdir, "cdktf.json"),
      JSON.stringify({
        language: "typescript",
        app: "true",
        codeMakerOutput: generated,
        sendCrashReports: "false",
        sendUsageTelemetry: "false",
        targetVersions: { opentofu: OPENTOFU_TARGET_VERSION },
        terraformProviders: pins.map((pin) => bindingSpecification(pin)),
        terraformModules: [],
      }),
    );
    await rm(generated, { recursive: true, force: true });
    const child = Bun.spawn(
      [
        "node",
        path.join(root, "node_modules/cdktn-cli/bin/cdktn"),
        "get",
        "--force",
      ],
      {
        cwd: workdir,
        env,
        stdout: "inherit",
        stderr: "inherit",
        windowsHide: true,
      },
    );
    const exitCode = await child.exited;
    if (exitCode !== 0) {
      throw new Error(`cdktn get failed (exit ${exitCode.toString()})`);
    }
  } finally {
    await rm(workdir, { recursive: true, force: true });
    if (localProviderRoot !== undefined)
      await rm(localProviderRoot, { recursive: true, force: true });
  }

  // The generator does not emit `override` modifiers, which this repository's
  // `noImplicitOverride` requires (TS4114 on every binding). The bindings are
  // third-party output, so they are exempted from checking instead of loosening
  // the compiler options for the stacks that import them; their types still
  // flow to those stacks.
  const NO_CHECK = "// @ts-nocheck\n";
  let count = 0;
  for await (const file of new Bun.Glob("**/*.ts").scan({
    cwd: generated,
    absolute: true,
  })) {
    const content = await Bun.file(file).text();
    if (!content.startsWith(NO_CHECK))
      await Bun.write(file, NO_CHECK + content);
    count += 1;
  }
  if (count === 0) throw new Error("cdktn get generated no bindings");
  console.log(
    `generated ${count.toString()} binding files for ${pins.map((pin) => pin.source).join(", ")}`,
  );
}

if (import.meta.main) await generate();
