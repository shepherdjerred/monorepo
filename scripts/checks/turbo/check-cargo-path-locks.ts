import path from "node:path";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { cargoPathLockErrors } from "./cargo-path-locks.ts";
import { readCargoManifests } from "./cargo-path-tasks.ts";

// All consumers see their own resolved dependencies. Checking the edited
// crate's lock alone misses an enabled feature in a different workspace.
const files = await trackedExistingFiles([
  ":(glob)**/Cargo.toml",
  ":(glob)**/Cargo.lock",
  ":(exclude)sandbox/**",
]);
const manifests = await readCargoManifests(files, process.cwd());
const locks = new Map(
  await Promise.all(
    files
      .filter((file) => path.posix.basename(file) === "Cargo.lock")
      .map(async (file) => [file, await Bun.file(file).text()] as const),
  ),
);
const errors = cargoPathLockErrors(manifests, locks);
if (errors.length > 0) {
  for (const error of errors)
    console.error(`check-cargo-path-locks: FAIL ${error}`);
  console.error(
    "Run `cargo tree --depth 0` beside each named lockfile and review the diff.",
  );
  process.exitCode = 1;
} else {
  console.log(
    `check-cargo-path-locks: OK (${String(manifests.size)} manifests, ${String(locks.size)} lockfiles)`,
  );
}
