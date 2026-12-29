/** Knip checks registered workspaces together, then attributes individual findings. */
import { z } from "zod";
import { runAllowExit } from "../run.ts";
import { listEntries, readBlobs } from "./git.ts";

export function isKnipTask(task: string): boolean {
  return task.startsWith("knip:");
}

function workspaceArgs(directories: string[]): string[] {
  return directories.flatMap((directory) => {
    // Knip interprets workspace selectors as globs. Only pass literal paths.
    if (!safeDirectory(directory)) {
      throw new Error(
        `Expected a literal workspace directory for ${directory}`,
      );
    }
    return ["--workspace", `./${directory}`];
  });
}

export function knipArgs(task: string): string[] {
  const directories = z
    .array(z.string())
    .min(1)
    .parse(JSON.parse(task.slice("knip:".length)));
  return [
    ...workspaceArgs(directories),
    "--include",
    "files,dependencies,devDependencies,subpaths",
    "--no-config-hints",
  ];
}

const KNIP_FILE = "knip-file:";
const KNIP_DEPENDENCY = "knip-dependency:";
const FileTarget = z.object({ directory: z.string(), file: z.string() });
const DependencyTarget = z.object({
  directory: z.string(),
  name: z.string().min(1),
});
type Dependency = z.infer<typeof DependencyTarget>;
type Target = z.infer<typeof FileTarget> | Dependency;

export function scopedKnipTask(target: Target): string {
  return (
    ("file" in target ? KNIP_FILE : KNIP_DEPENDENCY) + JSON.stringify(target)
  );
}

export function scopedTarget(task: string): Target | undefined {
  if (task.startsWith(KNIP_FILE))
    return FileTarget.parse(JSON.parse(task.slice(KNIP_FILE.length)));
  if (task.startsWith(KNIP_DEPENDENCY))
    return DependencyTarget.parse(
      JSON.parse(task.slice(KNIP_DEPENDENCY.length)),
    );
  return undefined;
}

const FILES = "files";
const DEPENDENCIES = "dependencies,devDependencies";
function scopedArgs(directories: string[], include: string): string[] {
  return [
    ...workspaceArgs(directories),
    "--include",
    include,
    "--no-config-hints",
  ];
}

export function knipFix(task: string): string | undefined {
  if (isKnipTask(task))
    return `bunx --no-install knip ${knipArgs(task).join(" ")}`;
  const target = scopedTarget(task);
  if (!target) return;
  const args = scopedArgs(
    [target.directory],
    "file" in target ? FILES : DEPENDENCIES,
  );
  const item = "file" in target ? target.file : target.name;
  return `bunx --no-install knip ${args.join(" ")} (check ${item})`;
}

const FileIssue = z.object({
  file: z.string().min(1),
  files: z.array(z.object({})).min(1),
});
const Declarations = z.array(z.object({ name: z.string().min(1) }));
const DependencyIssue = z
  .object({
    file: z.string().min(1),
    dependencies: Declarations,
    devDependencies: Declarations,
    optionalPeerDependencies: Declarations.optional(),
  })
  .refine(
    (row) =>
      row.dependencies.length +
        row.devDependencies.length +
        (row.optionalPeerDependencies?.length ?? 0) >
      0,
  );

async function issuesFor<T>(
  tree: string,
  targets: Target[],
  include: string,
  issue: z.ZodType<T>,
): Promise<T[]> {
  if (targets.length === 0) return [];
  const directories = [...new Set(targets.map((t) => t.directory))];
  const { exitCode, stdout } = await runAllowExit(
    [
      process.execPath,
      "x",
      "--no-install",
      "knip",
      ...scopedArgs(directories, include),
      "--reporter",
      "json",
    ],
    { cwd: tree, capture: true, echoCapturedStdout: false },
  );
  if (exitCode !== 0 && exitCode !== 1)
    throw new Error(`Knip failed with exit code ${String(exitCode)}`);
  const { issues } = z
    .object({ issues: z.array(issue) })
    .parse(JSON.parse(stdout));
  if (exitCode !== (issues.length === 0 ? 0 : 1))
    throw new Error(
      `Knip exit ${String(exitCode)} does not match its ${include} report`,
    );
  return issues;
}

/** Keep file and dependency scans separate. A finding can only fail its own task. */
export async function scopedKnipFailures(
  tree: string,
  tasks: readonly string[],
): Promise<string[]> {
  const targets = tasks.flatMap((task) => scopedTarget(task) ?? []);
  const files = targets.filter((t) => "file" in t);
  const dependencies = targets.filter((t) => "name" in t);
  const fileIssues = await issuesFor(tree, files, FILES, FileIssue);
  const unused = new Set(fileIssues.map((row) => row.file));
  const issues = await issuesFor(
    tree,
    dependencies,
    DEPENDENCIES,
    DependencyIssue,
  );
  return [
    ...files.filter((target) => unused.has(target.file)),
    ...dependencies.filter((target) =>
      issues.some(
        (row) =>
          row.file === target.directory + "/package.json" &&
          [...row.dependencies, ...row.devDependencies].some(
            (d) => d.name === target.name,
          ),
      ),
    ),
  ].map((target) => scopedKnipTask(target));
}

const MAX_MANIFESTS = 8;
const MAX_CANDIDATES = 12;
const MAX_BYTES = 256 * 1024;

const section = z.record(z.string(), z.string()).optional();
const manifest = z.object({
  dependencies: section,
  devDependencies: section,
  optionalDependencies: section,
  peerDependencies: section,
});

function additions(before: string, after: string): string[] {
  const base = manifest.parse(JSON.parse(before));
  const head = manifest.parse(JSON.parse(after));
  const prior = new Set(
    Object.values(base).flatMap((group) => Object.keys(group ?? {})),
  );
  return Object.keys({ ...head.dependencies, ...head.devDependencies }).filter(
    (name) => !prior.has(name),
  );
}

function safeDirectory(directory: string): boolean {
  return directory
    .split("/")
    .every((part) => /^[\w.-]+$/u.test(part) && part !== "." && part !== "..");
}

async function unmentioned(tree: string, { directory, name }: Dependency) {
  // A grep pattern must fit one argument and one line. Leave malformed
  // dependency keys to manifest validation.
  if (!name || name.length > 214 || name.includes("\0") || /[\r\n]/u.test(name))
    return false;
  const result = await runAllowExit(
    [
      "git",
      "grep",
      "--quiet",
      "--threads=1",
      "--no-textconv",
      "-F",
      "-e",
      name,
      "HEAD",
      "--",
      ":(top,literal)" + directory,
      ":(top,literal,exclude)" + directory + "/package.json",
    ],
    { cwd: tree },
  );
  if (result.exitCode === 0) return false;
  if (result.exitCode === 1) return true;
  throw new Error("git grep failed: " + result.stderr.trim());
}

/** Select a bounded set for Knip. Only Knip can judge whether a dependency is unused. */
export async function addedDependencyTargets(
  tree: string,
  base: string,
  files: readonly string[],
  workspaces: readonly { readonly directory: string }[],
): Promise<Dependency[]> {
  const changed = new Set(files);
  const owners = new Map<string, string>();
  for (const { directory } of workspaces) {
    const file = directory + "/package.json";
    if (changed.has(file) && safeDirectory(directory))
      owners.set(file, directory);
  }
  if (owners.size === 0 || owners.size > MAX_MANIFESTS) return [];

  const paths = [...owners.keys()];
  const previous = await listEntries(tree, base, paths);
  if (previous.length === 0) return [];
  const current = await listEntries(tree, "HEAD", paths);
  const pairs = current.flatMap((head) => {
    const directory = owners.get(head.path);
    const old = previous.find((entry) => entry.path === head.path);
    return directory === undefined || old === undefined || old.id === head.id
      ? []
      : [{ directory, old, head }];
  });
  const entries = pairs.flatMap(({ old, head }) => [old, head]);
  if (
    entries.length === 0 ||
    entries.reduce((sum, file) => sum + file.bytes, 0) > MAX_BYTES
  )
    return [];
  const source = await readBlobs(tree, entries);
  const candidates = pairs.flatMap(({ directory, old, head }) =>
    additions(source(old), source(head)).map((name) => ({ directory, name })),
  );
  if (candidates.length > MAX_CANDIDATES) return [];
  const targets: Dependency[] = [];
  for (const candidate of candidates) {
    if (await unmentioned(tree, candidate)) targets.push(candidate);
  }
  return targets;
}
