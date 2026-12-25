/**
 * Fails when a Turbo task can read a repository file that neither it nor any
 * task it depends on hashes, so a cached result could hide a change to that
 * file. See `unhashed-reads.ts` for the rule and `source-graph.ts` for how
 * reads are found.
 *
 * It also fails when a task that compiles Rust does not hash a crate it reaches
 * through a Cargo `path` dependency (`cargo-path-inputs.ts`). Those tasks
 * include ones verify never runs, so they come from their own small dry run.
 *
 * `bun run check-unhashed-reads` checks every task, from a nested
 * `turbo run --dry=json`. `bun run verify` instead passes `--summary` with
 * the summary of the run it just finished, so the check reuses that run's
 * task inventory instead of hashing the repository again.
 */

import { loadCargoTasks, readCargoManifests } from "./cargo-path-tasks.ts";
import {
  cargoPathDependencies,
  cargoPathErrors,
  crossings,
} from "./cargo-path-inputs.ts";
import { loadSources, withTasks } from "./repository.ts";
import { buildImportGraph } from "./source-graph.ts";
import { findUnhashedReads } from "./unhashed-reads.ts";

const MAX_REPORTED = 60;

function option(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--"))
    throw new Error(`${name} requires a value`);
  return value;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const summary = option(argv, "--summary");
  const sources = await loadSources();
  const model = await withTasks(
    sources,
    summary === undefined
      ? undefined
      : { summaryFile: summary, base: option(argv, "--base") },
  );
  const { findings, stale } = findUnhashedReads(model, buildImportGraph(model));
  for (const finding of findings.slice(0, MAX_REPORTED))
    console.error(
      `${finding.taskId} reads ${finding.file} without hashing it\n    via ${finding.chain.join(" -> ")}`,
    );
  if (findings.length > MAX_REPORTED)
    console.error(`... and ${String(findings.length - MAX_REPORTED)} more`);
  for (const message of stale) console.error(message);
  const manifests = await readCargoManifests(sources.files);
  const dependencies = cargoPathDependencies(manifests);
  const crossing = crossings(
    manifests,
    dependencies,
    sources.workspaces,
    sources.files,
  );
  const cargoErrors = cargoPathErrors(
    crossing,
    await loadCargoTasks(crossing.map(({ owner }) => owner)),
  );
  for (const error of cargoErrors) console.error(error);
  if (cargoErrors.length > 0)
    console.error(
      `\ncheck-unhashed-reads: FAIL (${String(cargoErrors.length)} Cargo path dependencies not hashed). Add the crate's Cargo.toml and sources to the task's inputs in the package's turbo.json, for example "$TURBO_ROOT$/packages/errors-rust/src/**".`,
    );
  if (findings.length > 0 || stale.length > 0) {
    console.error(
      `\ncheck-unhashed-reads: FAIL (${String(findings.length)} unhashed reads, ${String(stale.length)} stale exemptions). Add the file to the task's inputs (for example "$TURBO_ROOT$/<path>"), keep it in the upstream build hash, or record a reviewed exemption in scripts/checks/turbo/unhashed-reads.ts.`,
    );
  }
  if (findings.length > 0 || stale.length > 0 || cargoErrors.length > 0)
    process.exit(1);
  console.log(
    `check-unhashed-reads: OK (${String(model.tasks.length)} tasks${summary === undefined ? "" : " in this run"}; ${String(dependencies.length)} Cargo path dependencies, ${String(crossing.length)} reaching a crate outside their workspace)`,
  );
}
