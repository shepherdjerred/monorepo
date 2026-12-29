// Cross-machine git preflight and target worktree synchronization for Herdr takeovers.
import {
  lastSeg,
  normPath,
  samePath,
  type ExecResult,
  type MachineEnv,
  type Request,
  type Runtime,
  type WorktreeEntry,
} from "./request.ts";

const PORCELAIN_ARGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "status",
  "--porcelain",
];
const UNPUSHED_ARGS = [
  "--no-optional-locks",
  "rev-list",
  "-n1",
  "HEAD",
  "--not",
  "--remotes=origin",
];
const REPO_PARENTS = ["git", "Repos", "src", "code", "projects", ""];

const stripGitDir = (commonDir: string): string => {
  const n = normPath(commonDir);
  return n.toLowerCase().endsWith("/.git") ? normPath(n.slice(0, -5)) : n;
};

function relativeSubpath(top: string, cwd: string, win: boolean): string {
  const nt = normPath(top);
  const nc = normPath(cwd);
  if (samePath(nt, nc, win)) return "";
  const pfx = `${nt}/`;
  return (
    win ? nc.toLowerCase().startsWith(pfx.toLowerCase()) : nc.startsWith(pfx)
  )
    ? nc.slice(pfx.length)
    : "";
}

const stripHostAuth = (h: string): string =>
  (h.includes("@") ? h.slice(h.lastIndexOf("@") + 1) : h).replace(/:\d+$/u, "");

export function sanitizeWorktreeSlug(branch: string): string {
  const cleaned = branch
    .trim()
    .replaceAll(/[^\w.-]+/gu, "-")
    .replaceAll(/-+/gu, "-")
    .replaceAll(/^[.-]+|[.-]+$/gu, "");
  return cleaned === "" ? "worktree" : cleaned;
}

export function normalizeGitRemoteUrl(raw: string): string {
  let s = raw.trim();
  const proto = s.indexOf("://");
  if (proto > 0) {
    const rest = s.slice(proto + 3);
    const slash = rest.indexOf("/");
    s =
      slash === -1
        ? stripHostAuth(rest)
        : `${stripHostAuth(rest.slice(0, slash))}/${rest.slice(slash + 1)}`;
  } else {
    const colon = s.indexOf(":");
    const slash = s.indexOf("/");
    if (colon > 1 && (slash === -1 || colon < slash))
      s = `${stripHostAuth(s.slice(0, colon))}/${s.slice(colon + 1).replace(/^\/+/u, "")}`;
  }
  return s
    .replace(/\/+$/u, "")
    .replace(/\.git$/iu, "")
    .replace(/\/+$/u, "")
    .toLowerCase();
}

export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const out: { path: string; head: string; branch: string | null }[] = [];
  let cur: { path: string; head: string; branch: string | null } | null = null;
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith("worktree "))
      out.push((cur = { path: line.slice(9).trim(), head: "", branch: null }));
    else if (cur !== null && line.startsWith("HEAD "))
      cur.head = line.slice(5).trim();
    else if (cur !== null && line.startsWith("branch "))
      cur.branch = line
        .slice(7)
        .trim()
        .replace(/^refs\/heads\//u, "");
  }
  return out.filter((e) => e.path.length > 0);
}

const firstLine = (res: ExecResult, fallback: string): string =>
  ((res.stderr.trim() === "" ? res.stdout : res.stderr).trim().split("\n")[0] ??
    "") ||
  fallback;

const makeCtx = (
  req: Request,
  rt: Runtime,
  srcEnv: MachineEnv,
  dstEnv: MachineEnv,
) => {
  const checked = async (
    m: string | null,
    cwd: string,
    args: string[],
    err?: string,
  ) => {
    const res = await rt.git(m, cwd, args);
    if (err !== undefined && res.code !== 0)
      throw new Error(firstLine(res, err));
    return res;
  };
  return {
    req,
    rt,
    srcEnv,
    dstEnv,
    srcGit: (args: string[], err?: string) =>
      checked(req.machine, req.cwd, args, err),
    dstGit: (cwd: string, args: string[], err?: string) =>
      checked(req.targetMachine, cwd, args, err),
  };
};
type Ctx = ReturnType<typeof makeCtx>;

async function preflightGit(ctx: Ctx, rawTop: string, rawCommon: string) {
  const dirty = await ctx.srcGit(
    PORCELAIN_ARGS,
    "git status failed on source machine.",
  );
  if (dirty.stdout.trim() !== "")
    throw new Error(
      "Source checkout has uncommitted or untracked changes; commit and push to origin before moving to another machine.",
    );
  const headRes = await ctx.srcGit(
    ["rev-parse", "HEAD"],
    "Could not resolve HEAD commit.",
  );
  const headSha = headRes.stdout.trim();
  const sym = await ctx.srcGit(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch =
    sym.code === 0 && sym.stdout.trim() !== "" ? sym.stdout.trim() : null;
  const originRes = await ctx.srcGit(["remote", "get-url", "origin"]);
  const originUrl = originRes.stdout.trim();
  if (originUrl === "" || originRes.code !== 0)
    throw new Error("Source repository has no 'origin' remote configured.");
  const unpushed = await ctx.srcGit(
    UNPUSHED_ARGS,
    "Failed checking unpushed commits.",
  );
  if (unpushed.stdout.trim() !== "") {
    if (branch === null)
      throw new Error(
        "Detached HEAD has unpushed commits not on origin; push to origin before moving to another machine.",
      );
    const ls = await ctx.srcGit([
      "ls-remote",
      "--heads",
      "origin",
      `refs/heads/${branch}`,
    ]);
    const remoteSha = ls.stdout.trim().split(/\s+/u)[0] ?? "";
    if (remoteSha !== headSha || ls.code !== 0)
      throw new Error(
        `Branch "${branch}" has unpushed commits not on origin; push to origin before moving to another machine.`,
      );
  }
  const sourceTop = normPath(rawTop);
  const sourceMain = stripGitDir(rawCommon);
  const isLinkedWorktree = sourceTop.toLowerCase() !== sourceMain.toLowerCase();
  const worktreeSlug = isLinkedWorktree
    ? lastSeg(sourceTop, "worktree")
    : branch === null
      ? headSha.slice(0, 12)
      : sanitizeWorktreeSlug(branch);
  return {
    kind: "git" as const,
    headSha,
    branch,
    originUrl,
    isLinkedWorktree,
    repoName: lastSeg(sourceMain, "repo"),
    subpath: relativeSubpath(sourceTop, ctx.req.cwd, ctx.srcEnv.windows),
    worktreeSlug,
  };
}
type GitInfo = Awaited<ReturnType<typeof preflightGit>>;

async function preflightSource(ctx: Ctx) {
  const top = await ctx.srcGit(["rev-parse", "--show-toplevel"]);
  const common =
    top.code === 0
      ? await ctx.srcGit([
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ])
      : top;
  if (
    top.code === 0 &&
    common.code === 0 &&
    top.stdout.trim() !== "" &&
    common.stdout.trim() !== ""
  )
    return preflightGit(ctx, top.stdout.trim(), common.stdout.trim());
  const nc = normPath(ctx.req.cwd);
  const sh = normPath(ctx.srcEnv.home);
  const dh = normPath(ctx.dstEnv.home);
  const sub = relativeSubpath(sh, nc, ctx.srcEnv.windows);
  const mappedCwd = samePath(nc, sh, ctx.srcEnv.windows)
    ? dh
    : sub.length > 0
      ? `${dh}/${sub}`
      : nc;
  if (
    !(await ctx.rt.dirExists(
      ctx.req.targetMachine,
      mappedCwd,
      ctx.dstEnv.windows,
    ))
  )
    throw new Error(
      `Folder "${ctx.req.cwd}" is not a git repository and does not exist on ${ctx.req.targetMachine ?? "this computer"}.`,
    );
  return { kind: "folder" as const, mappedCwd };
}

async function findTargetRepoMain(ctx: Ctx, g: GitInfo): Promise<string> {
  const home = normPath(ctx.dstEnv.home);
  const defaults = REPO_PARENTS.map((d) =>
    d === "" ? `${home}/${g.repoName}` : `${home}/${d}/${g.repoName}`,
  );
  const seen = new Set<string>();
  const wanted = normalizeGitRemoteUrl(g.originUrl);
  for (const raw of [...ctx.req.targetRepoCandidates, ...defaults]) {
    const cand = normPath(raw.trim());
    const key = ctx.dstEnv.windows ? cand.toLowerCase() : cand;
    if (cand === "" || seen.has(key)) continue;
    seen.add(key);
    if (
      !(await ctx.rt.dirExists(ctx.req.targetMachine, cand, ctx.dstEnv.windows))
    )
      continue;
    const common = await ctx.dstGit(cand, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    if (common.code !== 0 || common.stdout.trim() === "") continue;
    const main = stripGitDir(common.stdout.trim());
    const origin = await ctx.dstGit(main, ["remote", "get-url", "origin"]);
    if (
      origin.code === 0 &&
      normalizeGitRemoteUrl(origin.stdout.trim()) === wanted
    )
      return main;
  }
  throw new Error(
    `Repository "${g.repoName}" (${g.originUrl}) was not found on ${ctx.req.targetMachine ?? "this computer"}.`,
  );
}

async function tryReuseMain(
  ctx: Ctx,
  main: string,
  entries: readonly WorktreeEntry[],
  g: GitInfo,
): Promise<string | null> {
  if (g.isLinkedWorktree) return null;
  const entry = entries.find((e) => samePath(e.path, main, ctx.dstEnv.windows));
  const clean = await ctx.dstGit(main, PORCELAIN_ARGS);
  if (entry === undefined || clean.code !== 0 || clean.stdout.trim() !== "")
    return null;
  if (entry.head === g.headSha) return normPath(main);
  if (g.branch === null || entry.branch !== g.branch) return null;
  const ff = await ctx.dstGit(main, ["merge", "--ff-only", g.headSha]);
  return ff.code === 0 ? normPath(main) : null;
}

async function reuseExistingWt(
  ctx: Ctx,
  wt: WorktreeEntry,
  g: GitInfo,
): Promise<string> {
  const label = ctx.req.targetMachine ?? "this computer";
  const st = await ctx.dstGit(wt.path, PORCELAIN_ARGS);
  if (st.code !== 0 || st.stdout.trim() !== "")
    throw new Error(
      `Target worktree ${wt.path} on ${label} has uncommitted changes.`,
    );
  if (wt.head !== g.headSha) {
    const unp = await ctx.dstGit(wt.path, UNPUSHED_ARGS);
    if (unp.code !== 0 || unp.stdout.trim() !== "")
      throw new Error(
        `Target worktree ${wt.path} on ${label} has unpushed commits.`,
      );
    const args =
      g.branch === null
        ? ["checkout", "--detach", g.headSha]
        : ["checkout", "-B", g.branch, g.headSha];
    await ctx.dstGit(wt.path, args, `git checkout failed in ${wt.path}.`);
  }
  return normPath(wt.path);
}

async function addFreshWt(
  ctx: Ctx,
  main: string,
  baseWt: string,
  g: GitInfo,
): Promise<string> {
  for (let n = 1; n <= 50; n++) {
    const cand = n === 1 ? baseWt : `${baseWt}-${String(n)}`;
    if (
      !(await ctx.rt.dirExists(ctx.req.targetMachine, cand, ctx.dstEnv.windows))
    ) {
      const add =
        g.branch === null
          ? ["worktree", "add", "--detach", cand, g.headSha]
          : ["worktree", "add", "-B", g.branch, cand, g.headSha];
      await ctx.dstGit(main, add, "git worktree add failed on target machine.");
      return normPath(cand);
    }
  }
  throw new Error(`No free worktree directory available under ${baseWt}.`);
}

async function syncTargetRepo(
  ctx: Ctx,
  g: GitInfo,
): Promise<{ top: string; cwd: string }> {
  const main = await findTargetRepoMain(ctx, g);
  await ctx.dstGit(
    main,
    ["fetch", "--prune", "origin"],
    "git fetch origin failed on target machine.",
  );
  const cat = await ctx.dstGit(main, [
    "cat-file",
    "-e",
    `${g.headSha}^{commit}`,
  ]);
  if (cat.code !== 0)
    throw new Error(
      `Commit ${g.headSha.slice(0, 10)} was not found on origin after git fetch; push your branch to origin first.`,
    );
  const wtOut = await ctx.dstGit(
    main,
    ["worktree", "list", "--porcelain"],
    "git worktree list failed.",
  );
  const entries = parseWorktreeList(wtOut.stdout);
  const reusedMain = await tryReuseMain(ctx, main, entries, g);
  if (reusedMain !== null)
    return {
      top: reusedMain,
      cwd: g.subpath ? `${reusedMain}/${g.subpath}` : reusedMain,
    };
  const baseWt = `${normPath(ctx.dstEnv.home)}/.herdr/worktrees/${g.repoName}/${g.worktreeSlug}`;
  const pool = g.isLinkedWorktree
    ? entries.filter((e) => !samePath(e.path, main, ctx.dstEnv.windows))
    : entries;
  const existing = pool.find(
    (e) =>
      (g.branch !== null && e.branch === g.branch) ||
      samePath(e.path, baseWt, ctx.dstEnv.windows),
  );
  const top =
    existing === undefined
      ? await addFreshWt(ctx, main, baseWt, g)
      : await reuseExistingWt(ctx, existing, g);
  return { top, cwd: g.subpath ? `${top}/${g.subpath}` : top };
}

export const gitSync = { makeCtx, preflightSource, syncTargetRepo };
