import {
  handoverStep,
  type LegacyTitle,
} from "#domain/legacy-handover/step.ts";
import type { LegacyTitle as LegacyTitleRow } from "#generated/prisma/client.ts";
import type {
  LegacyHandoverReport,
  LegacyTitleState,
} from "#shared/legacy-handover/contract.ts";
import type { LegacyApp, LegacyHandoverContext } from "./context.ts";
import { reconcileExclusions } from "./exclusions.ts";
import { endFollow, followTitle } from "./follow.ts";
import { isDownloadingInMedia, unknownFiles } from "./library.ts";

/**
 * Moves titles from Sonarr and Radarr to Media once they have arrived. The old
 * app stops monitoring a title before Media may fetch anything for it, and the
 * title's row remembers a handover that stopped in between, so at no point do
 * two apps look for the same thing.
 */
export async function handOverLegacyTitles(
  context: LegacyHandoverContext,
  options: { releaseAll: boolean; chosen: ReadonlySet<string> },
): Promise<LegacyHandoverReport> {
  const report: LegacyHandoverReport = {
    titles: [],
    exclusions: { added: 0, removed: 0 },
    errors: [],
  };
  const attempt = async (id: string, work: () => Promise<void>) => {
    context.plexBindingExecution().signal.throwIfAborted();
    try {
      await work();
    } catch (error) {
      report.errors.push({
        id,
        message: error instanceof Error ? error.message : "Unknown failure",
      });
    }
  };
  for (const app of context.apps)
    await attempt(app.name, async () => {
      const titles = await app.titles();
      if (titles.length === 0)
        throw new Error("It lists no titles, so none were changed");
      const saved = await context.db.legacyTitle.findMany({
        where: { id: { startsWith: `${app.name}:` } },
      });
      const rows = new Map(saved.map((row) => [row.id, row]));
      for (const title of titles)
        await attempt(title.id, async () => {
          const outcome = await settleTitle(context, app, {
            title,
            row: rows.get(title.id) ?? null,
            mayRelease: options.releaseAll || options.chosen.has(title.id),
          });
          if (outcome !== null)
            report.titles.push({
              id: title.id,
              title: title.title,
              ...outcome,
            });
        });
      const listed = new Set(titles.map((title) => title.id));
      for (const row of rows.values())
        if (!listed.has(row.id))
          await attempt(row.id, () => forgetTitle(context, row));
    });
  await attempt("maintainerr", async () => {
    report.exclusions = await reconcileExclusions(context);
  });
  return report;
}

async function settleTitle(
  context: LegacyHandoverContext,
  app: LegacyApp,
  input: {
    title: LegacyTitle;
    row: LegacyTitleRow | null;
    mayRelease: boolean;
  },
): Promise<{ state: LegacyTitleState; reason: string } | null> {
  const { title, row, mayRelease } = input;
  const now = context.now?.() ?? new Date();
  const step = handoverStep(title, row, {
    now,
    mediaIsDownloading: await isDownloadingInMedia(context.db, title),
  });
  const record = async (state: LegacyTitleState, reason: string) => {
    await recordTitle(context, { title, row, state, reason, now });
    return { state, reason };
  };
  if (step.step === "none") {
    // Someone turned it off in the old app before it arrived.
    if (row !== null && row.state !== "handed_over")
      await context.db.legacyTitle.delete({ where: { id: row.id } });
    return null;
  }
  if (step.step === "wait") return await record("arriving", step.reason);
  const number = Number(title.id.split(":")[1]);
  if (row?.state !== "releasing") {
    const unknown = await unknownFiles(context.db, await app.files(number));
    if (unknown > 0)
      return await record(
        "arriving",
        `Media has not seen ${String(unknown)} of its files yet`,
      );
    if (!mayRelease) return await record("ready", step.reason);
  }
  await record("releasing", step.reason);
  // Before the release, because Sonarr forgets what was missing once it stops
  // monitoring. Media holds the requests until the title is handed over.
  const followRequestId = await followTitle(context, title);
  await app.release(number);
  await context.db.legacyTitle.update({
    where: { id: title.id },
    data: {
      state: "handed_over",
      reason: step.reason,
      handedOverAt: now,
      ...(followRequestId === null ? {} : { followRequestId }),
    },
  });
  return { state: "handed_over", reason: step.reason };
}

async function recordTitle(
  context: LegacyHandoverContext,
  input: {
    title: LegacyTitle;
    row: LegacyTitleRow | null;
    state: LegacyTitleState;
    reason: string;
    now: Date;
  },
) {
  const { title, row, state, reason, now } = input;
  // Asked for again after a handover: the old app gets a new arrival window.
  const arrivingSince =
    row === null || row.state === "handed_over" ? now : row.arrivingSince;
  const fields = {
    kind: title.kind,
    tmdbId: title.tmdbId,
    title: title.title,
    state,
    reason,
    arrivingSince,
  };
  await context.db.legacyTitle.upsert({
    where: { id: title.id },
    create: { id: title.id, ...fields },
    update: fields,
  });
}

/** The old app no longer has it, usually because Maintainerr deleted it. */
async function forgetTitle(
  context: LegacyHandoverContext,
  row: LegacyTitleRow,
) {
  if (row.followRequestId !== null)
    await endFollow(context, row.followRequestId);
  await context.db.legacyTitle.delete({ where: { id: row.id } });
}
