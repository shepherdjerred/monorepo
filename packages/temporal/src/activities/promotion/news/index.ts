import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { deferredProviderBudgetReason } from "#lib/agent-runner/errors.ts";
import { promotionConfig } from "#config/promotion.ts";
import { recordPromotionExecutionOutcome } from "#shared/promotion/execution-health.ts";
import { promotionWindow } from "#shared/promotion/cadence.ts";
import {
  promotionRunBlocked,
  type PromotionState,
} from "#shared/promotion/model.ts";
import {
  type StormNewsAssignment,
  stormNewsOccurrenceId,
} from "#shared/promotion/news.ts";
import {
  promotionStore,
  readPromotionState,
} from "#activities/promotion/store.ts";
import { draftStormNews, stormNewsDestinations } from "./draft.ts";
import { pinStormMain, readStormCommitHistory } from "./history.ts";
import {
  readStormNewsLedger,
  storeStormNewsScan,
  updateStormNewsLedger,
} from "./store.ts";

async function prepareStormNewsCycle(input: { id: string; through: string }) {
  const [config, ledger] = await Promise.all([
    promotionConfig(),
    readStormNewsLedger(),
  ]);
  if (!config.enabled) return null;
  const existing = ledger.cycles.find((cycle) => cycle.id === input.id);
  if (existing !== undefined) return existing;
  const head = await pinStormMain(Context.current().cancellationSignal);
  const result = await updateStormNewsLedger((current) => {
    if (!current.cycles.some((cycle) => cycle.id === input.id))
      current.cycles.push({ ...input, head, completed: false });
  });
  const winner = result.cycles.find((cycle) => cycle.id === input.id);
  if (winner === undefined)
    throw new Error("Storm news cycle was not persisted");
  return winner;
}

async function scanStormNews(input: {
  id: string;
  occurrenceId: string;
  at: string;
}) {
  const store = promotionStore();
  const [ledger, config] = await Promise.all([
    readStormNewsLedger(store),
    promotionConfig(),
  ]);
  const cycle = ledger.cycles.find((candidate) => candidate.id === input.id);
  if (cycle === undefined)
    throw new Error("Storm news cycle is missing its pinned revision");
  if (cycle.completed || !config.enabled) return { status: "skipped" };
  return await withActivityHeartbeat(
    Context.current(),
    async ({ signal }) => {
      const commits = await readStormCommitHistory(
        cycle.head,
        cycle.through,
        signal,
      );
      const seen = new Set(
        ledger.drafts.flatMap((draft) =>
          draft.updates.flatMap((update) => update.commits),
        ),
      );
      const draft = await draftStormNews({
        commits: commits.filter((commit) => !seen.has(commit.sha)),
        store,
        model: config.model,
        dailySpendUsd: config.dailySpendUsd,
        occurrenceId: input.occurrenceId,
        signal,
      }).catch((error: unknown) => {
        const reason = deferredProviderBudgetReason(error);
        if (reason !== undefined) return { status: "deferred", reason };
        throw error;
      });
      if ("status" in draft) return draft;
      await storeStormNewsScan(
        { cycle, ...draft, occurrenceId: input.occurrenceId, at: input.at },
        store,
      );
      return { status: "recorded" };
    },
    { stage: "scan-storm-news" },
  );
}

async function recordStormNewsFailure(input: {
  id: string;
  occurrenceId: string;
  at: string;
}) {
  const ledger = await updateStormNewsLedger((current) => {
    if (
      !current.cycles.some((cycle) => cycle.id === input.id && cycle.completed)
    ) {
      current.health = recordPromotionExecutionOutcome(current.health, {
        ...input,
        outcome: "failure",
      });
    }
  });
  return {
    completed: ledger.cycles.some(
      (cycle) => cycle.id === input.id && cycle.completed,
    ),
  };
}

async function listDueStormNews() {
  const store = promotionStore();
  const [ledger, config] = await Promise.all([
    readStormNewsLedger(store),
    promotionConfig(),
  ]);
  if (!config.enabled) return [];
  const targets = new Map(
    stormNewsDestinations().map((target) => [target.id, target]),
  );
  const results: { targetId: string; news: StormNewsAssignment }[] = [];
  const scheduled = new Set<string>();
  for (const draft of ledger.drafts.filter(
    ({ decision }) => decision === "approved",
  )) {
    for (const targetId of draft.approvedTargets) {
      const target = targets.get(targetId);
      if (
        target === undefined ||
        scheduled.has(targetId) ||
        !config.enabledTargets.includes(targetId) ||
        draft.receipts.some((receipt) => receipt.targetId === targetId)
      )
        continue;
      const news = {
        draftId: draft.id,
        revision: draft.revision,
        occurrenceId: stormNewsOccurrenceId(draft.id, draft.revision, targetId),
      };
      const state = await readPromotionState(store, targetId);
      if (await settleStormNewsPublication({ ...news, targetId }, state))
        continue;
      if (
        state.lock !== null ||
        promotionRunBlocked(state) ||
        !promotionWindow(target, state, Date.now()).canDispatch
      )
        continue;
      results.push({ targetId, news });
      scheduled.add(targetId);
    }
  }
  return results;
}

async function settleStormNewsPublication(
  input: StormNewsAssignment & { targetId: string },
  state: PromotionState,
) {
  const url = state.attempts.find(
    (attempt) =>
      attempt.newsAssignmentId === input.occurrenceId &&
      attempt.status === "verified",
  )?.receiptUrl;
  if (url === undefined || url === null) return false;
  await updateStormNewsLedger((ledger) => {
    const draft = ledger.drafts.find(
      (candidate) => candidate.id === input.draftId,
    );
    if (
      draft?.revision !== input.revision ||
      !draft.approvedTargets.includes(input.targetId)
    )
      throw new Error("Storm news receipt is missing its approved assignment");
    const old = draft.receipts.find(
      (receipt) => receipt.targetId === input.targetId,
    );
    if (old?.url === url) return;
    if (old !== undefined)
      throw new Error("A different Storm news receipt is already recorded");
    draft.receipts.push({ targetId: input.targetId, url });
  });
  return true;
}

export const stormNewsControlActivities = {
  prepareStormNewsCycle,
  recordStormNewsFailure,
  listDueStormNews,
  settleStormNewsPublication: async (
    input: StormNewsAssignment & { targetId: string },
  ) =>
    await settleStormNewsPublication(
      input,
      await readPromotionState(promotionStore(), input.targetId),
    ),
};

export const stormNewsAgentActivities = { scanStormNews };
