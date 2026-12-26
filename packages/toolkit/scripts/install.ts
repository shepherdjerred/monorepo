import { $ } from "bun";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { recordBrowserRuntimeHint } from "#lib/browser/spawn.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";
import { resolveToolkitBuildStamp } from "#lib/version/build-stamp.ts";
import {
  buildSteps,
  codesignArgv,
  developerIdIdentity,
  installBinary,
  installPaths,
  installPlatform,
  syncTurboShimHardlink,
  windowsTurboShimPath,
} from "./install-core.ts";
import { restartAgentReporter } from "./install-reporter.ts";

if (import.meta.main) {
  const home = os.homedir();
  const platform = installPlatform(process.platform);
  const root = path.dirname(import.meta.dir);
  const paths = installPaths(home, platform);
  const stamp = resolveToolkitBuildStamp(root);
  if (stamp === null) {
    throw new Error(
      "install:local must run inside a git checkout of the monorepo",
    );
  }
  const steps = buildSteps(home, platform, stamp);
  // Resolve the signing identity before building so a missing certificate
  // fails before anything is replaced.
  const identity =
    platform === "darwin"
      ? developerIdIdentity(
          await $`security find-identity -v -p codesigning`.text(),
        )
      : null;
  for (const step of steps) {
    await $`${[...step.argv]}`.cwd(root);
  }
  await mkdir(path.dirname(paths.binary), { recursive: true });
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
