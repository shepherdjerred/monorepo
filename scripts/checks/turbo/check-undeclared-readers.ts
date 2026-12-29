/**
 * Fails when a Turbo task hashes a file of a workspace it does not depend on,
 * or one outside every workspace, and CI's affected selection would not run it
 * for a change to that file. See `undeclared-readers.ts` for the rule.
 *
 * This check always inspects every task from its own `turbo run --dry=json`,
 * even when verify runs it before the task graph. A change to the
 * workspace that owns a file is what adds or removes a read, and by definition
 * that change does not select the reader.
 */

import { resolveChangeBase } from "../../tools/change-scope.ts";
import { loadSelection } from "./selection.ts";
import { dryRun, REPOSITORY } from "./turbo-cli.ts";
import {
  findUndeclaredReads,
  type KnownRead,
  parseKnownReads,
  undeclaredReadErrors,
} from "./undeclared-readers.ts";
import { KNOWN_READS_FILE } from "./workspaces.ts";

/** The list at the change base; undefined where it does not exist yet. */
async function knownAtBase(
  root: string,
  base: string,
): Promise<KnownRead[] | undefined> {
  const result = await Bun.$`git show ${`${base}:${KNOWN_READS_FILE}`}`
    .cwd(root)
    .quiet()
    .nothrow();
  if (result.exitCode === 0) return parseKnownReads(result.stdout.toString());
  const stderr = result.stderr.toString();
  if (/does not exist in|exists on disk, but not in/u.test(stderr))
    return undefined;
  throw new Error(
    `check-undeclared-readers: cannot read the base list: ${stderr}`,
  );
}

if (import.meta.main) {
  const root = REPOSITORY;
  const base = await resolveChangeBase(
    "check-undeclared-readers",
    root,
    Bun.env,
  );
  const dry = dryRun(["--filter=!//"]);
  const model = loadSelection(dry);
  const reads = findUndeclaredReads(model);
  const known = parseKnownReads(
    await Bun.file(`${root}/${KNOWN_READS_FILE}`).text(),
  );
  const errors = undeclaredReadErrors(
    reads,
    known,
    await knownAtBase(root, base),
  );
  if (process.argv.includes("--check-test-inputs")) {
    const { newTestReads } = await import("./direct-test-reads.ts");
    const changed =
      await Bun.$`git diff --name-only -z --no-renames ${base} HEAD --`
        .cwd(root)
        .quiet()
        .text();
    const added = await newTestReads(
      changed.split("\0"),
      () => model.workspaces.map((w) => w.directory),
      { tree: root, base, head: "HEAD" },
    );
    if (added.size > 0) {
      const { directTestErrors } = await import("./unhashed-reads.ts");
      const { loadSources, withInventory } = await import("./repository.ts");
      errors.push(
        ...directTestErrors(
          withInventory(await loadSources(Bun.env, new Set(added.keys())), dry),
          added,
        ),
      );
    }
  }
  for (const error of errors) console.error(error);
  if (errors.length > 0) {
    console.error(
      `\ncheck-undeclared-readers: FAIL (${String(errors.length)}). For an unhashed test read, add the missing task input shown above. For an undeclared reader, stop hashing the file (move the rule to a root check, which every run includes); declare the workspace that owns it as a dependency (a file outside every workspace has none); or list the reader in UNDECLARED_READERS in scripts/ci/undeclared-readers.ts.`,
    );
    process.exit(1);
  }
  console.log(
    `check-undeclared-readers: OK (${String(model.tasks.length)} tasks, ${String(known.length)} known reads)`,
  );
}
