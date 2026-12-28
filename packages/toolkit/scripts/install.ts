import { $ } from "bun";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { recordBrowserRuntimeHint } from "#lib/browser/spawn.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";
import { resolveToolkitBuildStamp } from "#lib/version/build-stamp.ts";
import { buildSteps, WINDOWS_LAUNCHER_COMPILER } from "./install-build.ts";
import {
  codesignArgv,
  developerIdIdentity,
  installBinary,
  installPaths,
  installPlatform,
  syncTurboShimHardlink,
  windowsTurboShimPath,
} from "./install-core.ts";
import { restartAgentReporter } from "./install-reporter.ts";
import {
  signedArtifactArgument,
  verifySignedToolkit,
} from "./install-signed.ts";

if (import.meta.main) {
  const home = os.homedir();
  const platform = installPlatform(process.platform);
  const artifact = signedArtifactArgument(process.argv.slice(2), platform);
  const root = path.dirname(import.meta.dir);
  const paths = installPaths(home, platform);
  const stamp = resolveToolkitBuildStamp(root);
  if (stamp === null) {
    throw new Error(
      "install:local must run inside a git checkout of the monorepo",
    );
  }
  await mkdir(path.dirname(paths.binary), { recursive: true });
  if (artifact === undefined) {
    const steps = buildSteps(home, platform, stamp);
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
    for (const step of steps) {
      await $`${[...step.argv]}`.cwd(root);
    }
    for (const step of steps) {
      await installBinary(
        path.join(root, step.output),
        step.destination,
        platform,
        {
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
  } else {
    await installBinary(path.resolve(artifact), paths.binary, platform, {
      sign: (stagedPath) =>
        verifySignedToolkit(stagedPath, stamp, spawnCapture, process.arch),
    });
    console.log(`Installed verified Toolkit to ${paths.binary}`);
  }
  if (platform === "win32") {
    const turboShim = windowsTurboShimPath(home);
    await syncTurboShimHardlink(paths.binary, turboShim);
    console.log(`Linked turbo.exe shim to ${turboShim}`);
  } else {
    await rm(paths.legacyBinary, { force: true });
  }
  await recordBrowserRuntimeHint(path.resolve(root, "../.."));
  console.log(
    await restartAgentReporter({
      platform,
      binary: paths.binary,
      uid: os.userInfo().uid,
      run: spawnCapture,
    }),
  );
}
