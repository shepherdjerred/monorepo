import { metric, type Metric } from "#lib/ci/load.ts";

const GB = 1e9;

export const WRITERS = [
  "workspaces",
  "buildkit",
  "delivery",
  "caches",
] as const;
export type Writer = (typeof WRITERS)[number];
/** Gigabytes per day each writer may put on the CI pool. */
export const WRITER_BUDGET_GB: Readonly<Record<Writer, number>> = {
  workspaces: 250,
  buildkit: 100,
  delivery: 50,
  caches: 70,
};
export const TOTAL_BUDGET_GB = 500;
const CI_WORKSPACE_STORAGE_CLASS = "ci-workspace";

export function writerOf(namespace: string, storageClass: string): Writer {
  if (storageClass === CI_WORKSPACE_STORAGE_CLASS) return "workspaces";
  if (namespace === "buildkitd") return "buildkit";
  return namespace.startsWith("delivery-") ? "delivery" : "caches";
}

// The CI node's pool drive, as declared in rules/storage/nvme.ts.
const CI_POOL = 'node="liskov",zpool="zfspv-pool-nvme"';
const CI_DATASETS = 'node="liskov",dataset=~"zfspv-pool-nvme/pvc-.*"';
const CLAIMS =
  'max by (volumename, namespace, storageclass) (last_over_time(kube_persistentvolumeclaim_info{volumename!=""}[24h]))';

/**
 * Logical bytes written to each claim's dataset in 24h, by claim namespace and
 * class. A workspace dataset lives for minutes and its counter starts at zero,
 * so its largest scraped value is its total (as `ciWorkspaceWrites` in
 * nvme.ts does); increase() would drop the bytes before the first scrape. A
 * long-lived claim's counter spans its whole life, so only increase() isolates
 * the last 24h.
 */
function claimWrites(counterWindow: "max_over_time" | "increase"): string {
  return `sum by (namespace, storageclass) (${CLAIMS} * on(volumename) group_left() label_replace(max by (dataset) (${counterWindow}(node_zfs_zpool_dataset_nwritten{${CI_DATASETS}}[24h])), "volumename", "$1", "dataset", "[^/]+/(.+)"))`;
}

export type WriterRow = {
  readonly writer: Writer;
  readonly gigabytes: number;
  readonly budgetGigabytes: number;
  readonly overBudget: boolean;
};

export type WritesScorecard = {
  readonly windowHours: 24;
  readonly writers: WriterRow[];
  readonly totalGigabytes: number;
  readonly totalBudgetGigabytes: number;
  readonly overTotalBudget: boolean;
  /** The pool drive's physical writes, when its recording rule has a sample. */
  readonly poolPhysicalGigabytes: number | null;
};

/** Combine workspace (max_over_time) and long-lived (increase) claim samples. */
export function writesScorecard(
  workspaceSamples: readonly Metric[],
  longLivedSamples: readonly Metric[],
  poolPhysicalBytes: number | null,
): WritesScorecard {
  const bytes = new Map<Writer, number>(WRITERS.map((writer) => [writer, 0]));
  const add = (sample: Metric, keep: (writer: Writer) => boolean) => {
    const writer = writerOf(
      sample.metric["namespace"] ?? "",
      sample.metric["storageclass"] ?? "",
    );
    if (keep(writer))
      bytes.set(writer, (bytes.get(writer) ?? 0) + Number(sample.value[1]));
  };
  for (const sample of workspaceSamples)
    add(sample, (writer) => writer === "workspaces");
  for (const sample of longLivedSamples)
    add(sample, (writer) => writer !== "workspaces");
  const writers = WRITERS.map((writer) => {
    const gigabytes = (bytes.get(writer) ?? 0) / GB;
    return {
      writer,
      gigabytes,
      budgetGigabytes: WRITER_BUDGET_GB[writer],
      overBudget: gigabytes > WRITER_BUDGET_GB[writer],
    };
  });
  const totalGigabytes = writers.reduce((sum, row) => sum + row.gigabytes, 0);
  return {
    windowHours: 24,
    writers,
    totalGigabytes,
    totalBudgetGigabytes: TOTAL_BUDGET_GB,
    overTotalBudget: totalGigabytes > TOTAL_BUDGET_GB,
    poolPhysicalGigabytes:
      poolPhysicalBytes === null ? null : poolPhysicalBytes / GB,
  };
}

export async function poolWrites(
  signal?: AbortSignal,
): Promise<WritesScorecard> {
  const [workspaces, longLived, physical] = await Promise.all([
    metric(claimWrites("max_over_time"), signal),
    metric(claimWrites("increase"), signal),
    // The recording rule is an extra; the claim sums above are the verdict.
    metric(
      `zfs_pool:physical_written_bytes:increase24h{${CI_POOL}}`,
      signal,
    ).catch(() => null),
  ]);
  const sample = physical?.[0];
  return writesScorecard(
    workspaces,
    longLived,
    sample === undefined ? null : Number(sample.value[1]),
  );
}

export function formatWrites(writes: WritesScorecard): string[] {
  return [
    `CI pool writes, last ${String(writes.windowHours)}h (logical GB written to claims / budget per day):`,
    ...writes.writers.map(
      (row) =>
        `  ${row.writer.padEnd(11)} ${row.gigabytes.toFixed(0).padStart(6)} / ${String(row.budgetGigabytes).padStart(3)}${row.overBudget ? "  OVER" : ""}`,
    ),
    `  ${"total".padEnd(11)} ${writes.totalGigabytes.toFixed(0).padStart(6)} / ${String(writes.totalBudgetGigabytes).padStart(3)}${writes.overTotalBudget ? "  OVER" : ""}`,
    writes.poolPhysicalGigabytes === null
      ? "  pool physical writes: unavailable"
      : `  pool physical writes: ${writes.poolPhysicalGigabytes.toFixed(0)} GB`,
  ];
}
