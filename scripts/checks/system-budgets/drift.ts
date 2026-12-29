/** Check one stale, source-only PR on current main before reserving a train.
 * This is a preflight only. The complete CI budget gate still runs. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { readBlobs, type Entry } from "../../lib/gates/git.ts";
import { breaches } from "./evaluate.ts";
import { measureWorkspace } from "./measure.ts";
import { BUDGETS_FILE, parseBudgets } from "./schema.ts";

const SHA = z.string().regex(/^[a-f0-9]{40}$/u);
const DEFAULT =
  'import { defineArchitecture } from "@shepherdjerred/architecture";\n\n// Baseline only: no runtime import cycles under src/.\nexport default defineArchitecture({});\n';
const CAP = ".cap-baseline.json";
const SOURCE =
  /^(packages\/[a-z0-9][a-z0-9-]*)\/src\/(?:\w[\w.-]*\/)*\w[\w.-]*\.(?:[cm]?[jt]sx?|json|css)$/u;

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    windowsHide: true,
    env: {
      PATH: Bun.env["PATH"],
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
    },
    maxBuffer: 512 * 1024,
    timeout: 5000,
    stderr: "ignore",
  });
  if (
    result.exitCode === 1 &&
    ["merge-tree", "merge-base"].includes(args[0] ?? "")
  )
    return "";
  if (!result.success) throw new Error("Budget drift Git inspection failed");
  const output = result.stdout.toString();
  return args.includes("-z") ? output : output.trimEnd();
}

function target(repo: string, base: string, head: string) {
  const fork = git(repo, "merge-base", "--all", base, head);
  if (fork === base || !SHA.safeParse(fork).success) return null;
  const files = (to: string, ...scope: string[]) =>
    git(
      repo,
      "diff-tree",
      "--no-renames",
      "-r",
      "-z",
      "--name-only",
      fork,
      to,
      "--",
      ...scope,
    );
  const paths = files(head)
    .split("\0")
    .filter((file) => file !== "" && file !== CAP);
  const workspace = SOURCE.exec(paths[0] ?? "")?.[1];
  if (
    workspace === undefined ||
    paths.some((file) => SOURCE.exec(file)?.[1] !== workspace)
  )
    return null;
  return files(base, workspace) === "" ? null : workspace;
}

// Only raw regular blobs. Validate sizes and paths before reading any contents.
function entries(repo: string, tree: string, workspace: string) {
  const metadata = [
    "package.json",
    BUDGETS_FILE,
    "tsconfig.base.json",
    CAP,
    workspace + "/architecture.config.ts",
    workspace + "/tsconfig.json",
    workspace + "/package.json",
  ];
  const listing = git(
    repo,
    "ls-tree",
    "-rlz",
    tree,
    "--",
    workspace + "/src",
    ...metadata,
  );
  const files: Entry[] = [];
  let size = 0;
  for (const record of listing.split("\0").filter(Boolean)) {
    const match =
      /^100(?:644|755) blob ([a-f0-9]{40}) +(\d+)\t([\w./-]+)$/u.exec(record);
    const [, id, count, file] = match ?? [];
    if (id === undefined || file === undefined || count === undefined)
      return null;
    if (
      !metadata.includes(file) &&
      (SOURCE.exec(file)?.[1] !== workspace ||
        /\/(?:node_modules\/|package\.json$|tsconfig\.json$)/iu.test(file))
    )
      return null;
    const bytes = Number(count);
    size += bytes;
    if (bytes > 1024 * 1024 || size > 8 * 1024 * 1024 || files.length >= 1000)
      return null;
    if (file !== CAP) files.push({ path: file, id, bytes });
  }
  return files;
}

const tsConfig = z.object({
  compilerOptions: z
    .object({
      paths: z.never().optional(),
      plugins: z.never().optional(),
      baseUrl: z.never().optional(),
      rootDirs: z.never().optional(),
    })
    .optional(),
  references: z.never().optional(),
  extends: z.literal("../../tsconfig.base.json").optional(),
});

function supportedConfig(config: string, parent: string | undefined) {
  const parsed = tsConfig.safeParse(JSON.parse(config));
  if (!parsed.success) return false;
  if (!parsed.data.extends) return true;
  return (
    parent !== undefined &&
    tsConfig
      .extend({ extends: z.never().optional() })
      .safeParse(JSON.parse(parent)).success
  );
}

async function measure(repo: string, tree: string, workspace: string) {
  const repoRoot = path.join(repo, tree);
  const files = entries(repo, tree, workspace);
  if (!files) return null;
  const source = await readBlobs(repo, files);
  const texts = new Map(files.map((file) => [file.path, source(file)]));
  const definition = texts.get(workspace + "/architecture.config.ts");
  if (definition !== undefined && definition !== DEFAULT) return null;
  const manifest = texts.get(workspace + "/package.json");
  const config = texts.get(workspace + "/tsconfig.json");
  const budgets = texts.get(BUDGETS_FILE);
  const root = texts.get("package.json");
  if (
    manifest === undefined ||
    config === undefined ||
    budgets === undefined ||
    root === undefined
  )
    return null;
  if (!supportedConfig(config, texts.get("tsconfig.base.json"))) return null;
  const row = parseBudgets(budgets)[workspace];
  const { workspaces } = z
    .object({ workspaces: z.array(z.string()) })
    .parse(JSON.parse(root));
  if (!row || !workspaces.includes(workspace)) return null;

  // Never import a subject's architecture config or load tsconfig plugins.
  // The supported configs all use default roots and no alias mappings.
  const pkg = path.join(repoRoot, workspace);
  await mkdir(pkg, { recursive: true });
  await writeFile(path.join(pkg, "package.json"), manifest);
  await writeFile(path.join(pkg, "tsconfig.json"), "{}");
  for (const [file, text] of texts) {
    if (!file.startsWith(workspace + "/src/") || !/\.[cm]?[jt]sx?$/u.test(file))
      continue;
    const dest = path.join(repoRoot, file);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, text, { flag: "wx" });
  }
  const values = await measureWorkspace({
    repoRoot,
    workspace,
    workspaces,
    tracked: new Set(texts.keys()),
  });
  if ("unmeasured" in values) return null;
  return breaches(row, values).map(({ number, measured, side, limit }) =>
    [
      number,
      String(measured),
      side === "above" ? ">" : "<",
      String(limit),
    ].join(" "),
  );
}

export async function budgetDrift(root: string, base: string, head: string) {
  SHA.parse(base);
  SHA.parse(head);
  const objects = git(
    root,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  );
  if (/[\r\n]/u.test(objects)) return null;
  const scratch = await mkdtemp(
    path.join(await realpath(tmpdir()), "budget-drift-"),
  );
  try {
    // A private object store keeps merge-tree writes and configured merge
    // drivers out of the source checkout. There is no remote or worktree.
    git(scratch, "init", "--quiet", "--bare", "--template=");
    await writeFile(
      path.join(scratch, "objects/info/alternates"),
      objects + "\n",
    );
    if (
      git(scratch, "cat-file", "-t", base) !== "commit" ||
      git(scratch, "cat-file", "-t", head) !== "commit"
    )
      return null;
    const workspace = target(scratch, base, head);
    if (workspace === null || !entries(scratch, head, workspace)) return null;
    const before = await measure(scratch, base, workspace);
    if (!before || before.length > 0) return null;
    const merged = git(
      scratch,
      "merge-tree",
      "--write-tree",
      "--no-messages",
      base,
      head,
    );
    if (!merged) return null;
    const violations = await measure(scratch, SHA.parse(merged), workspace);
    return violations === null ? null : { workspace, violations };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function checkHead(root: string, args: readonly string[]) {
  const [base, head] = z.tuple([SHA, SHA]).parse(args);
  if (git(root, "rev-parse", "HEAD") !== head) return null;
  return budgetDrift(root, base, head);
}

if (import.meta.main) {
  try {
    console.log(
      JSON.stringify(await checkHead(process.cwd(), Bun.argv.slice(2))),
    );
  } catch {
    console.error("Budget drift inspection failed");
    process.exitCode = 1;
  }
}
