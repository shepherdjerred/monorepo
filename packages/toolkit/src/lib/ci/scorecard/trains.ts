import {
  MERGE_TRAIN_BRANCH_RE,
  type MergeTrainList,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type {
  MergeList,
  MergeMember,
} from "@shepherdjerred/ops-model/merge.ts";
import { MergeClient } from "#lib/merge/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { percent, spread, spreadLine, type Spread } from "./spread.ts";

export type TrainScorecard = {
  /** Later than the window's start when the API's train cap cut it short. */
  readonly coveredSince: string;
  readonly trains: number;
  readonly outcomes: Readonly<Record<string, number>>;
  /** Finished trains of two or more batches that no bisect created. */
  readonly multiBatchRoots: number;
  readonly multiBatchRootsBisected: number;
  readonly bisectTrees: {
    readonly finished: number;
    /** Every member of the tree's root later landed with the same head. */
    readonly noCulprit: number;
    readonly noCulpritMinutes: number;
  };
  /** Woodpecker time, start to finish, of these trains' pipelines. */
  readonly pipelineMinutes: number;
  readonly flakeRetries: number;
  readonly landedBatches: number;
  /** Batch submission to its train landing, for batches the API still lists. */
  readonly submitToLand: Spread;
};

function headKey(member: MergeMember): string {
  return `${String(member.pr)}@${member.headSha}`;
}

function minutesByTrain(
  pipelines: readonly WoodpeckerPipeline[],
): Map<string, number> {
  const minutes = new Map<string, number>();
  for (const pipeline of pipelines) {
    const id = MERGE_TRAIN_BRANCH_RE.exec(pipeline.branch ?? "")?.groups?.[
      "id"
    ];
    const { started, finished } = pipeline;
    if (id === undefined || started === undefined || started === 0) continue;
    if (finished === undefined || finished === 0) continue;
    minutes.set(id, (minutes.get(id) ?? 0) + (finished - started) / 60);
  }
  return minutes;
}

export function trainScorecard(
  list: MergeTrainList,
  batches: MergeList["items"],
  pipelines: readonly WoodpeckerPipeline[],
  window: { readonly since: number; readonly until: number },
): TrainScorecard {
  const trains = list.items.filter((train) => {
    const created = Date.parse(train.createdAt) / 1000;
    return created >= window.since && created <= window.until;
  });
  const oldest = Math.min(
    ...list.items.map((train) => Date.parse(train.createdAt) / 1000),
  );
  const coveredSince =
    list.truncated === true ? Math.max(window.since, oldest) : window.since;

  const children = Map.groupBy(list.items, (train) => train.parentTrainId);
  const tree = (train: MergeTrainStatus): MergeTrainStatus[] => [
    train,
    ...(children.get(train.id) ?? []).flatMap((child) => tree(child)),
  ];
  const landed = new Set(
    list.items.flatMap((train) =>
      train.members
        .filter((member) => member.status === "landed")
        .flatMap((member) => member.members.map((pr) => headKey(pr))),
    ),
  );
  const roots = trains.filter((train) => train.parentTrainId === null);
  const multiBatch = roots.filter(
    (train) => train.terminal && train.members.length >= 2,
  );
  const bisected = roots
    .filter((train) => train.state === "bisected")
    .map((root) => ({ root, nodes: tree(root) }))
    .filter(({ nodes }) => nodes.every((node) => node.terminal));
  const noCulprit = bisected.filter(({ root }) =>
    root.members
      .filter((member) => member.status === "bisected")
      .every((member) => member.members.every((pr) => landed.has(headKey(pr)))),
  );

  const minutes = minutesByTrain(pipelines);
  const minutesOf = (nodes: readonly MergeTrainStatus[]) =>
    nodes.reduce((sum, node) => sum + (minutes.get(node.id) ?? 0), 0);

  const submitted = new Map(
    batches.map((batch) => [batch.id, Date.parse(batch.createdAt)]),
  );
  const landings = trains.flatMap((train) =>
    train.members
      .filter((member) => member.status === "landed")
      .map((member) => {
        const from = submitted.get(member.batchId);
        return from === undefined || train.landedAt === undefined
          ? null
          : (Date.parse(train.landedAt) - from) / 1000;
      }),
  );
  return {
    coveredSince: new Date(coveredSince * 1000).toISOString(),
    trains: trains.length,
    outcomes: Object.fromEntries(
      [...Map.groupBy(trains, (train) => train.state)].map(([state, group]) => [
        state,
        group.length,
      ]),
    ),
    multiBatchRoots: multiBatch.length,
    multiBatchRootsBisected: multiBatch.filter(
      (train) => train.state === "bisected",
    ).length,
    bisectTrees: {
      finished: bisected.length,
      noCulprit: noCulprit.length,
      noCulpritMinutes: noCulprit.reduce(
        (sum, { nodes }) => sum + minutesOf(nodes),
        0,
      ),
    },
    pipelineMinutes: minutesOf(trains),
    flakeRetries: trains.reduce((sum, train) => sum + train.flakeRetries, 0),
    landedBatches: landings.length,
    submitToLand: spread(landings),
  };
}

export async function readTrains(
  pipelines: readonly WoodpeckerPipeline[],
  window: { readonly since: number; readonly until: number },
  signal: AbortSignal,
): Promise<TrainScorecard> {
  const config = await loadToolkitConfig();
  const client = new MergeClient(await config.value("opsDashboardUrl"));
  const [trains, batches] = await Promise.all([
    client.trains(signal),
    client.list(false, signal),
  ]);
  return trainScorecard(trains, batches.items, pipelines, window);
}

export function formatTrains(card: TrainScorecard): string[] {
  const { bisectTrees } = card;
  return [
    `Merge Trains since ${card.coveredSince}: ${String(card.trains)}`,
    `  outcomes       ${Object.entries(card.outcomes)
      .toSorted(([, left], [, right]) => right - left)
      .map(([state, count]) => `${state} ${String(count)}`)
      .join(", ")}`,
    `  bisected       ${percent(card.multiBatchRootsBisected, card.multiBatchRoots)} of multi-batch root trains (${String(card.multiBatchRootsBisected)} of ${String(card.multiBatchRoots)})`,
    `  no culprit     ${String(bisectTrees.noCulprit)} of ${String(bisectTrees.finished)} finished bisect trees`,
    `  their CI time  ${percent(bisectTrees.noCulpritMinutes, card.pipelineMinutes)} of train pipeline-minutes (${bisectTrees.noCulpritMinutes.toFixed(0)} of ${card.pipelineMinutes.toFixed(0)})`,
    `  flake retries  ${String(card.flakeRetries)}`,
    spreadLine("submit to land", card.submitToLand) +
      ` of ${String(card.landedBatches)} landed`,
  ];
}
