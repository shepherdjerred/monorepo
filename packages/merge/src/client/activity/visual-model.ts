import type { ActivityRun } from "@shepherdjerred/ops-model/merge-activity.ts";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import type { Pulls, BatchOwners } from "#src/client/queue-model.ts";
export type VisualProps = {
  allRows?: MergeStatus[];
  allRuns?: ActivityRun[];
  rows: MergeStatus[];
  trains: MergeTrainStatus[];
  runs: ActivityRun[];
  selected: string;
  pr: number;
  runKey: string | undefined;
  pulls: Pulls;
  owners: BatchOwners;
  maxParallelTrains: number;
  now: number;
  choose: (batchId: string, pr?: number, runKey?: string) => void;
};
