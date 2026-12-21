import { z } from "zod";
import type {
  MergeMember,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { REPOSITORY } from "#lib/ci/github.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";
import {
  LandingPullSchema,
  membershipReader,
  pullPath,
  resolveMembers,
  type GitHubRead,
} from "./merge-stack.ts";
import {
  gitExecutable,
  readSpiceBranches,
  type SpiceBranchMetadata,
} from "./spice-state.ts";
import { runGitSpice } from "./run.ts";

const Pull = LandingPullSchema.extend({
  state: z.literal("open"),
  merged: z.literal(false),
  draft: z.literal(false),
  auto_merge: z.null(),
  node_id: z.string().min(1),
});
type Pull = z.infer<typeof Pull>;
const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const safeOrigin =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)shepherdjerred\/monorepo(?:\.git)?$/u;
const repo = z.object({
  trunk: z.literal("main"),
  remote: z.literal("origin"),
  remotes: z.never().optional(),
});
const children = z.array(z.object({ number: z.int().positive() }));

type RefreshIO = {
  read: GitHubRead;
  git: (...args: string[]) => Promise<string>;
  branches: () => Promise<ReadonlyMap<string, SpiceBranchMetadata>>;
  spice: (args: string[]) => Promise<number>;
  checkAttempt: () => Promise<void>;
};

async function verifyChildren(pulls: Pull[], read: GitHubRead) {
  for (const [index, pull] of pulls.entries()) {
    const next = pulls[index + 1];
    const url = `/repos/${REPOSITORY}/pulls?state=open&base=${encodeURIComponent(pull.head.ref)}&per_page=2`;
    const active = children.parse(await read(url));
    if (
      active.length !== (next === undefined ? 0 : 1) ||
      active[0]?.number !== next?.number
    )
      throw new Error(
        "Additional or changed GitHub dependents. Review them manually.",
      );
  }
}

function sameBranches(original: Pull[], current: Pull[]) {
  if (
    current.some(
      (pull, i) =>
        pull.head.ref !== original[i]?.head.ref ||
        pull.node_id !== original[i].node_id ||
        pull.stack?.number !== original[i].stack?.number ||
        pull.base.ref !== original[i].base.ref,
    )
  )
    throw new Error(
      "Main or pull request branches changed during refresh. Inspect the stack.",
    );
}

function verifyPublishedMembers(pulls: Pull[], members: MergeMember[]) {
  for (const [index, pull] of pulls.entries()) {
    const prior = pulls[index - 1];
    const expected = members[index];
    if (
      pull.number !== expected?.pr ||
      pull.head.sha !== expected.headSha ||
      pull.base.ref !== (prior?.head.ref ?? "main") ||
      (prior !== undefined && pull.base.sha !== prior.head.sha) ||
      !/^\w[\w./-]*$/u.test(pull.head.ref) ||
      pull.head.ref === "main"
    )
      throw new Error(
        "PR identity, branch, parent or head changed. Review the published stack.",
      );
  }
}

async function observe(members: MergeMember[], read: GitHubRead) {
  const top = members.at(-1);
  if (top === undefined) throw new Error("Missing top PR");
  const pulls = await Promise.all(
    members.map(async (m) => Pull.parse(await read(pullPath(m.pr)))),
  );
  verifyPublishedMembers(pulls, members);
  if (members.length > 1) {
    const native = await resolveMembers(top.pr, true, read);
    if (
      native.length !== members.length ||
      native.some(
        (m, i) => m.pr !== members[i]?.pr || m.headSha !== members[i].headSha,
      )
    )
      throw new Error(
        "Registered stack changed. Review the complete stack before retrying.",
      );
  } else if (pulls[0]?.stack != null) {
    throw new Error("A single PR cannot refresh part of a registered stack.");
  }
  await verifyChildren(pulls, read);
  return pulls;
}

async function remoteMain(git: RefreshIO["git"]) {
  const rows = await git("ls-remote", "--refs", "origin", "refs/heads/main");
  const entry = rows
    .split("\n")
    .find((line) => line.endsWith("\trefs/heads/main"));
  const hash = entry?.split("\t")[0];
  const parsed = sha.safeParse(hash);
  if (!parsed.success)
    throw new Error("Remote branch moved. Inspect origin before retrying.");
  return parsed.data;
}

async function workspace(pulls: Pull[], expectedMain: string, io: RefreshIO) {
  const { git } = io;
  const top = pulls.at(-1)?.head.ref;
  if (
    top === undefined ||
    (await git("symbolic-ref", "HEAD")) !== "refs/heads/" + top ||
    (await git(
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    )) !== ""
  )
    throw new Error(
      "Refresh requires the clean owning worktree at the submitted top branch.",
    );
  const worktrees = await git("worktree", "list", "--porcelain", "-z");
  const paths = worktrees.split("\0");
  const affected = new Set(pulls.map((p) => "branch refs/heads/" + p.head.ref));
  const owners = paths.filter((field) => affected.has(field));
  if (owners.length !== 1 || owners[0] !== "branch refs/heads/" + top)
    throw new Error(
      "Another worktree owns a member. Stop and coordinate with its owner.",
    );
  if (
    !repo.safeParse(JSON.parse(await git("show", "refs/spice/data:repo")))
      .success ||
    !safeOrigin.test(await git("remote", "get-url", "--all", "origin")) ||
    !safeOrigin.test(
      await git("remote", "get-url", "--push", "--all", "origin"),
    )
  )
    throw new Error(
      "Refresh requires a main-based git-spice checkout with a single monorepo origin.",
    );
  const base = await git("rev-parse", "--verify", "refs/heads/main");
  if (base !== expectedMain)
    throw new Error(
      "Local main is stale. Fast-forward main in its owning worktree before retrying.",
    );
  return base;
}

async function verifySpice(pulls: Pull[], io: RefreshIO) {
  const branches = await io.branches();
  const raw = await io.git(
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    "refs/spice/data",
    "--",
    "branches",
  );
  const tracked = raw.split("\0").filter(Boolean);
  if (tracked.length !== branches.size)
    throw new Error(
      "Unreadable git-spice branch metadata. Inspect the worktree first.",
    );
  const affected = new Set(pulls.map((p) => p.head.ref));
  for (const branch of branches.values()) {
    if (
      branch.baseName !== undefined &&
      affected.has(branch.baseName) &&
      !affected.has(branch.name)
    )
      throw new Error(
        "Additional git-spice dependents. Refresh the complete stack manually.",
      );
  }
  for (const p of pulls) {
    const local = branches.get(p.head.ref);
    if (
      local?.prNumber !== p.number ||
      local.prGqlId !== p.node_id ||
      local.baseName !== p.base.ref ||
      local.upstreamBranch !== p.head.ref
    )
      throw new Error(
        "Git-spice PR, base or upstream differs from the submitted stack.",
      );
  }
}

async function verifyRefs(
  pulls: Pull[],
  main: string,
  git: RefreshIO["git"],
  expected?: MergeMember[],
) {
  const references = new Map([
    ["refs/heads/main", sha.parse(main)],
    ...pulls.map((p) => ["refs/heads/" + p.head.ref, p.head.sha] as const),
  ] as const);
  const rows = await git("ls-remote", "--refs", "origin", ...references.keys());
  const lines = rows.split("\n");
  for (const [ref, hash] of references) {
    if (!lines.includes(hash + "\t" + ref))
      throw new Error("Remote branch moved. Inspect origin before retrying.");
  }
  for (const [i, p] of pulls.entries()) {
    const ref = p.head.ref;
    if (
      (await git("rev-parse", "--verify", "refs/heads/" + ref)) !==
        (expected?.[i]?.headSha ?? p.head.sha) ||
      (await git("rev-parse", "--verify", "refs/remotes/origin/" + ref)) !==
        p.head.sha ||
      (await git("rev-parse", "--symbolic-full-name", ref + "@{upstream}")) !==
        "refs/remotes/origin/" + ref
    )
      throw new Error(
        "Local head or lease differs from the submitted PR. Check branch tracking.",
      );
  }
}

async function precompute(pulls: Pull[], main: string, git: RefreshIO["git"]) {
  const trees: string[] = [];
  for (const [i, p] of pulls.entries()) {
    const parent = pulls[i - 1]?.head.sha;
    const ancestor = await git("merge-base", parent ?? main, p.head.sha);
    if (i === 0 && ancestor === main)
      throw new Error("Already based on main. Use retry without --refresh.");
    if (parent !== undefined && ancestor !== parent)
      throw new Error(
        "Nonlinear downstack. Repair it manually with git-spice.",
      );
    // A clean three-way merge of each cumulative head must match the restacked tree.
    trees.push(
      sha.parse(await git("merge-tree", "--write-tree", main, p.head.sha)),
    );
  }
  return trees;
}

async function restacked(
  pulls: Pull[],
  trees: string[],
  main: string,
  git: RefreshIO["git"],
) {
  let parent = main;
  const members: MergeMember[] = [];
  for (const [i, p] of pulls.entries()) {
    const head = sha.parse(
      await git("rev-parse", "--verify", "refs/heads/" + p.head.ref),
    );
    if (
      head === parent ||
      head === p.head.sha ||
      (await git("merge-base", parent, head)) !== parent ||
      (await git("rev-parse", "--verify", head + "^{tree}")) !== trees[i]
    )
      throw new Error(
        "Restacked content or ancestry differs from the clean merge. Inspect before publishing.",
      );
    members.push({ pr: p.number, headSha: head });
    parent = head;
  }
  return members;
}

export async function refreshDownstack(
  item: MergeStatus,
  io: RefreshIO,
): Promise<MergeMember[]> {
  if (
    item.state !== "needs-action" ||
    !item.needsAction ||
    item.terminal ||
    item.producer !== undefined ||
    item.mode === "automatic" ||
    (item.mode === "single") !== (item.members.length === 1)
  )
    throw new Error(
      "Only a failed operator submission can refresh its own downstack.",
    );
  const original = await observe(item.members, io.read);
  const originMain = await remoteMain(io.git);
  const main = await workspace(original, originMain, io);
  await verifySpice(original, io);
  await verifyRefs(original, main, io.git);
  const trees = await precompute(original, main, io.git);
  const branch = original.at(-1)?.head.ref;
  if (branch === undefined) throw new Error("Missing branch");
  const flags = ["--branch", branch, "--no-prompt"];
  await io.checkAttempt();
  if ((await io.spice(["downstack", "restack", ...flags])) !== 0)
    throw new Error(
      "Restack stopped. Inspect git status and resolve conflicts manually before submitting.",
    );
  const next = await restacked(original, trees, main, io.git);
  const observed = await observe(item.members, io.read);
  sameBranches(original, observed);
  if ((await workspace(observed, main, io)) !== main)
    throw new Error("Main moved during restack. Inspect the local result.");
  await verifySpice(observed, io);
  await verifyRefs(observed, main, io.git, next);
  await io.checkAttempt();
  if (
    (await io.spice([
      "downstack",
      "submit",
      ...flags,
      "--update-only",
      "--no-web",
      "--nav-comment=false",
    ])) !== 0
  )
    throw new Error(
      "Submission interrupted. Inspect every remote head before retrying.",
    );
  const published = await observe(next, io.read);
  sameBranches(original, published);
  await workspace(published, main, io);
  await verifySpice(published, io);
  await verifyRefs(published, main, io.git);
  return next;
}

export async function refreshMembers(
  item: MergeStatus,
  signal: AbortSignal,
  checkAttempt: () => Promise<void>,
) {
  const cwd = process.cwd();
  const env: Record<string, string | undefined> = {
    ...Bun.env,
    GIT_TERMINAL_PROMPT: "0",
  };
  let count = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(env["GIT_CONFIG_COUNT"] ?? 0);
  for (const name of [
    "rebase.updateRefs",
    "rerere.enabled",
    "push.followTags",
    "remote.origin.mirror",
  ]) {
    env["GIT_CONFIG_KEY_" + String(count)] = name;
    env["GIT_CONFIG_VALUE_" + String(count)] = "false";
    count++;
  }
  env["GIT_CONFIG_COUNT"] = String(count);
  return refreshDownstack(item, {
    checkAttempt,
    read: await membershipReader(signal),
    branches: () => readSpiceBranches(cwd, env),
    git: async (...args) => {
      signal.throwIfAborted();
      const result = await spawnCapture([gitExecutable(env), ...args], {
        cwd,
        env,
      });
      if (result.exitCode !== 0)
        throw new Error(
          args[0] === "merge-tree"
            ? "No clean merge. Resolve the stack manually with git-spice."
            : "Failed local or remote git inspection. Verify this checkout before continuing.",
        );
      return result.stdout.trimEnd();
    },
    spice: (args) =>
      runGitSpice(args, env, {
        cwd,
        signal,
        stdin: "ignore",
        stdoutToStderr: true,
        // Native update-only submit. The general submit extension rewrites unrelated
        // upstream settings and registers agent links, neither belongs in Merge.
        submitHook: () => Promise.resolve(null),
      }),
  });
}
