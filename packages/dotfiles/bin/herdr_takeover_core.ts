// Detached session-takeover core: prepare a handoff bundle from the stalled
// terminal, optionally verify/sync git state and copy the handoff to another
// machine, open the replacement agent, then close the stalled pane/tab/space.
import { applyCarryOverToRequest } from "./takeover/carry-over.ts";
import { gitSync } from "./takeover/git-sync.ts";
import {
  launchAgent,
  prepareHandoff as prepareTakeoverHandoff,
} from "./takeover/prompt.ts";
import {
  bareTerminal,
  isCrossMachine,
  lastSeg,
  qualifiedTerminal,
  samePath,
  shortTitle,
  type NewSpaceResult,
  type NewTabResult,
  type Outcome,
  type PreparedSummary,
  type Progress,
  type Request,
  type Runtime,
  type Step,
} from "./takeover/request.ts";

type Reporter = (
  step: Step,
  title: string | null,
  handoff: string | null,
) => void | Promise<void>;
type Ctx = ReturnType<typeof gitSync.makeCtx>;

export const launch = (
  req: Request,
  prepared: { readonly title: string; readonly prompt: string },
) => launchAgent(req, prepared, { shortTitle, isCrossMachine });

const prepareHandoff = (req: Request, rt: Runtime): Promise<PreparedSummary> =>
  prepareTakeoverHandoff(req, rt, { qualifiedTerminal, bareTerminal });

async function openOnTarget(
  ctx: Ctx,
  target: { top: string; cwd: string },
  launched: ReturnType<typeof launch>,
): Promise<NewSpaceResult> {
  const spaces = await ctx.rt.listSpaces();
  const open = spaces.find(
    (s) =>
      (s.machine ?? null) === ctx.req.targetMachine &&
      s.folder !== null &&
      samePath(s.folder, target.top, ctx.dstEnv.windows),
  );
  const taskOpt = launched.task === null ? {} : { task: launched.task };
  const tabOpt = launched.tabTitle === null ? {} : { tab: launched.tabTitle };
  const nameOpt = launched.tabTitle === null ? {} : { name: launched.tabTitle };
  if (open === undefined) {
    return ctx.rt.newSpace({
      machine: ctx.req.targetMachine ?? "",
      name: ctx.req.spaceName ?? launched.tabTitle ?? "Session",
      folder: target.cwd,
      ...tabOpt,
      argv: launched.argv,
      ...taskOpt,
      focus: true,
    });
  }
  const tab = await ctx.rt.newTab({
    space: open.id,
    folder: target.cwd,
    ...nameOpt,
    argv: launched.argv,
    ...taskOpt,
    focus: true,
  });
  await ctx.rt.selectSpace({ id: open.id });
  return { space: open.id, tab: tab.tab, terminal: tab.terminal };
}

async function migrateAcrossMachines(
  req: Request,
  rt: Runtime,
  report: Reporter,
): Promise<Outcome> {
  await report("preflight", null, null);
  const ctx = gitSync.makeCtx(
    req,
    rt,
    await rt.machineEnv(req.machine),
    await rt.machineEnv(req.targetMachine),
  );
  const pre = await gitSync.preflightSource(ctx);
  await report("preparing", null, null);
  const prepared = await prepareHandoff(req, rt);
  const md = prepared.handoffPath
    ? await rt.readHandoff(
        req.machine,
        prepared.handoffPath,
        ctx.srcEnv.windows,
      )
    : prepared.prompt;
  const th = await rt.writeTargetHandoff(
    req.targetMachine,
    ctx.dstEnv,
    lastSeg(prepared.handoffPath.replaceAll("\\", "/"), "handoff.md"),
    md,
  );
  const rewritten = prepared.handoffPath
    ? prepared.prompt.replaceAll(prepared.handoffPath, th)
    : prepared.prompt;
  const finalPrompt = `${rewritten}\n(Session migrated from ${req.machine ?? "local machine"} to ${req.targetMachine ?? "local machine"}; any raw source transcript path above was on the source machine — read ${th}.)`;
  const target =
    pre.kind === "git"
      ? (await report("syncing", prepared.title, th),
        await gitSync.syncTargetRepo(ctx, pre))
      : { top: pre.mappedCwd, cwd: pre.mappedCwd };
  await report("opening", prepared.title, th);
  const resolvedReq = applyCarryOverToRequest(
    req.launcher === "auto"
      ? {
          ...req,
          launcher: ctx.dstEnv.windows
            ? ("profile" as const)
            : ("wrapper" as const),
        }
      : req,
    prepared.artifacts,
  );
  const launched = launch(resolvedReq, {
    title: prepared.title,
    prompt: finalPrompt,
  });
  const created = await openOnTarget(ctx, target, launched);
  await report("closing", prepared.title, th);
  if (req.splitTab) await rt.closePane({ pane: req.pane });
  else if (req.spaceTabCount <= 1)
    await rt.closeSpace({ id: req.space, confirmed: true });
  else await rt.closeTab({ id: req.tab, confirmed: true });
  return {
    title: launched.tabTitle ?? prepared.title,
    cwd: target.cwd,
    handoffPath: th,
    terminal: created.terminal,
    tab: created.tab,
    space: created.space,
    targetMachine: req.targetMachine,
    migrated: true,
    splitTab: req.splitTab,
    messageSent: "argument",
  };
}

export async function takeOverSession(
  req: Request,
  rt: Runtime,
  progress?: (update: Progress) => void | Promise<void>,
): Promise<Outcome> {
  const report: Reporter = (step, title, handoffPath) =>
    progress?.({ step, title, handoffPath });
  if (isCrossMachine(req)) return migrateAcrossMachines(req, rt, report);
  await report("preparing", null, null);
  const prepared = await prepareHandoff(req, rt);
  let resolvedReq = applyCarryOverToRequest(req, prepared.artifacts);
  if (resolvedReq.launcher === "auto") {
    const env = await rt.machineEnv(resolvedReq.targetMachine);
    resolvedReq = {
      ...resolvedReq,
      launcher: env.windows ? "profile" : "wrapper",
    };
  }
  await report("opening", prepared.title, prepared.handoffPath);
  const { argv, task, tabTitle } = launch(resolvedReq, prepared);
  let opened: NewTabResult;
  if (req.splitTab) {
    const terminal = await rt.splitPane({
      direction: "right",
      pane: req.pane,
      argv,
    });
    opened = { tab: null, terminal };
    await report("closing", prepared.title, prepared.handoffPath);
    await rt.closePane({ pane: req.pane });
  } else {
    opened = await rt.newTab({
      space: req.space,
      folder: prepared.cwd,
      argv,
      ...(tabTitle === null ? {} : { name: tabTitle }),
      ...(task === null ? {} : { task }),
      ...(req.focus === undefined ? {} : { focus: req.focus }),
    });
    await report("moving", prepared.title, prepared.handoffPath);
    await rt.moveTab({
      ...(opened.tab === null ? {} : { id: opened.tab }),
      index: req.tabIndex,
    });
    await report("closing", prepared.title, prepared.handoffPath);
    await rt.closeTab({ id: req.tab, confirmed: true });
  }
  return {
    title: tabTitle ?? prepared.title,
    cwd: prepared.cwd,
    handoffPath: prepared.handoffPath,
    terminal: opened.terminal,
    tab: opened.tab,
    space: req.space,
    targetMachine: req.machine,
    migrated: false,
    splitTab: req.splitTab,
    messageSent: "argument",
  };
}
