import path from "node:path";
import { z } from "zod";
import type { CapturedResult } from "#lib/spawn-capture.ts";
import type { ToolkitBuildStamp } from "#lib/version/build-stamp.ts";

const appleTeam = z.object({ teamId: z.string().regex(/^[A-Z0-9]{10}$/) });
const signedBuild = z.object({
  commit: z.string(),
  inputDigest: z.string(),
});

/** Run against the staged file, before replacing or executing the live binary. */
export async function verifySignedToolkit(
  stagedPath: string,
  stamp: ToolkitBuildStamp,
  run: (argv: readonly string[]) => Promise<CapturedResult>,
  arch: string,
): Promise<void> {
  const manifest = path.resolve(
    import.meta.dir,
    "../../homelab/src/apple-apps.json",
  );
  const { teamId } = appleTeam.parse(await Bun.file(manifest).json());
  const requirement =
    'identifier "red.sjer.toolkit" and anchor apple generic ' +
    "and certificate leaf[field.1.2.840.113635.100.6.1.13] exists " +
    `and certificate leaf[subject.OU] = "${teamId}"`;
  const signature = await run([
    "/usr/bin/codesign",
    "--verify",
    "--strict",
    `-R=${requirement}`,
    stagedPath,
  ]);
  if (signature.exitCode !== 0) {
    throw new Error(
      `Toolkit signature verification failed: ${signature.stderr.trim()}`,
    );
  }
  const nativeArch = arch === "x64" ? "x86_64" : arch;
  const architecture = await run([
    "/usr/bin/lipo",
    stagedPath,
    "-verify_arch",
    nativeArch,
  ]);
  if (architecture.exitCode !== 0) {
    throw new Error(
      `Toolkit artifact must support ${nativeArch}: ${architecture.stderr.trim()}`,
    );
  }
  const version = await run([stagedPath, "--version", "--json"]);
  if (version.exitCode !== 0) {
    throw new Error("Could not read verified Toolkit artifact build stamp");
  }
  const build = signedBuild.parse(JSON.parse(version.stdout));
  if (
    build.commit !== stamp.commit ||
    build.inputDigest !== stamp.inputDigest
  ) {
    throw new Error(
      `Signed Toolkit artifact does not match checkout ${stamp.commit}`,
    );
  }
}
