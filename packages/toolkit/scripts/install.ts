import { $ } from "bun";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnCapture } from "#lib/spawn-capture.ts";
import type { ToolkitBuildStamp } from "#lib/version/build-stamp.ts";
import { buildSteps, WINDOWS_LAUNCHER_COMPILER } from "./install-build.ts";
import {
  codesignArgv,
  developerIdIdentity,
  installBinary,
  installPaths,
  installPlatform,
  syncTurboShimHardlink,
  windowsTurboShimPath,
  type InstallPlatform,
} from "./install-core.ts";
import {
  assertInstallSourceUnchanged,
  installCheckoutRoot,
  installedStampMatches,
  parseInstallMode,
  verifiedInstallStamp,
} from "./install-source.ts";

async function windowsCompanionsAreInstalled(
  home: string,
  binary: string,
): Promise<boolean> {
  const launcher = path.join(path.dirname(binary), "agent-launch.exe");
  if (!(await Bun.file(launcher).exists())) return false;
  const [installed, shim] = await Promise.all([
    stat(binary, { bigint: true }),
    stat(windowsTurboShimPath(home), { bigint: true }).catch(() => null),
  ]);
  return (
    shim !== null && shim.dev === installed.dev && shim.ino === installed.ino
  );
}

async function currentInstall(options: {
  readonly home: string;
  readonly platform: InstallPlatform;
  readonly binary: string;
  readonly stamp: ToolkitBuildStamp;
}): Promise<boolean> {
  const { home, platform, binary, stamp } = options;
  if (!(await Bun.file(binary).exists())) return false;
  if (
    platform === "win32" &&
    !(await windowsCompanionsAreInstalled(home, binary))
  ) {
    return false;
  }
  return installedStampMatches(
    await spawnCapture([binary, "--version", "--json"]),
    stamp,
  );
}

async function buildAndInstall(options: {
  readonly home: string;
  readonly platform: InstallPlatform;
  readonly root: string;
  readonly stamp: ToolkitBuildStamp | null;
  readonly verifySource: () => void;
}): Promise<void> {
  const { home, platform, root, stamp, verifySource } = options;
  await mkdir(path.join(root, "dist"), { recursive: true });
  // Different runs must never share the file they are about to install.
  const output = await mkdtemp(path.join(root, "dist", "install-"));
  try {
    const steps = buildSteps(
      home,
      platform,
      stamp,
      path.relative(root, output),
    );
    if (platform === "win32") {
      // Only the standalone launcher uses the newer AOT compiler.
      await $`mise install ${WINDOWS_LAUNCHER_COMPILER}`.cwd(root);
    }
    const identity =
      platform === "darwin"
        ? developerIdIdentity(
            await $`security find-identity -v -p codesigning`.text(),
          )
        : null;
    verifySource();
    for (const step of steps) {
      await $`${[...step.argv]}`.cwd(root);
    }
    // The stamped executable is installed last so a failed companion update
    // cannot leave an apparently current Toolkit installation behind.
    for (const step of steps.toReversed()) {
      await installBinary(
        path.join(root, step.output),
        step.destination,
        platform,
        {
          beforeReplace: verifySource,
          sign:
            identity === null
              ? undefined
              : async (stagedPath, identifierName) => {
                  await $`${codesignArgv(identity, stagedPath, identifierName)}`.cwd(
                    root,
                  );
                },
        },
      );
      console.log(
        `Installed ${path.basename(step.destination)} to ${step.destination}`,
      );
    }
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}

async function installLocal(): Promise<void> {
  const home = os.homedir();
  const platform = installPlatform(process.platform);
  const mode = parseInstallMode(process.argv.slice(2), platform);
  const root = path.dirname(import.meta.dir);
  const checkout = installCheckoutRoot(root);
  const paths = installPaths(home, platform);
  const stamp = mode.kind === "preview" ? null : verifiedInstallStamp(checkout);
  const verifySource = () => {
    if (stamp !== null) assertInstallSourceUnchanged(checkout, stamp);
  };

  if (stamp !== null && mode.kind === "if-stale") {
    if (await currentInstall({ home, platform, binary: paths.binary, stamp })) {
      verifySource();
      console.log(`Toolkit is current at ${stamp.commit}. Skipped rebuild.`);
      return;
    }
    await $`${process.execPath} install --frozen-lockfile`.cwd(checkout);
  }
  if (mode.kind === "signed-artifact") {
    if (stamp === null)
      throw new Error("Signed artifact installation requires a build stamp");
    const { verifySignedToolkit } = await import("./install-signed.ts");
    await installBinary(path.resolve(mode.file), paths.binary, platform, {
      beforeReplace: verifySource,
      sign: (stagedPath) =>
        verifySignedToolkit(stagedPath, stamp, spawnCapture, process.arch),
    });
    console.log(`Installed verified Toolkit to ${paths.binary}`);
  } else {
    await buildAndInstall({ home, platform, root, stamp, verifySource });
    if (stamp === null) console.log("Installed an unstamped Toolkit preview.");
  }
  if (platform === "win32") {
    const turboShim = windowsTurboShimPath(home);
    await syncTurboShimHardlink(paths.binary, turboShim);
    console.log(`Linked turbo.exe shim to ${turboShim}`);
  } else {
    await rm(paths.legacyBinary, { force: true });
  }
  const { recordBrowserRuntimeHint } = await import("#lib/browser/spawn.ts");
  const { restartAgentReporter } = await import("./install-reporter.ts");
  await recordBrowserRuntimeHint(checkout);
  console.log(
    await restartAgentReporter({
      platform,
      binary: paths.binary,
      uid: os.userInfo().uid,
      run: spawnCapture,
    }),
  );
}

if (import.meta.main) await installLocal();
