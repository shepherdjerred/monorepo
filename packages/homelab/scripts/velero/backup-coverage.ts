import { z } from "zod";
import { PVC_BACKUP_POLICY } from "#cdk8s/src/backup-policy/pvc-backup-policy.ts";
import { resources } from "./backup-inventory.ts";
import { isStream } from "./backup-review.ts";

const name = z.string().min(1);
const time = z.iso.datetime({ offset: true });
const Claim = z.object({
  metadata: z.object({
    name,
    namespace: name,
    creationTimestamp: time,
    labels: z.record(z.string(), z.string()),
  }),
  spec: z.object({ volumeName: name.optional() }),
});
const Backup = z.object({
  metadata: z.object({ name }),
  status: z.object({ phase: name, startTimestamp: time.optional() }),
  spec: z.object({
    storageLocation: name,
    resourcePolicy: z.object({ name }).optional(),
    labelSelector: z.unknown(),
    includedNamespaces: z.array(name).optional(),
    excludedNamespaces: z.array(name).optional(),
  }),
});
const Report = z.object({
  format: z.literal(1),
  through: time,
  records: z.array(
    z.object({
      Key: name,
      IsLatest: z.boolean(),
      bucket: name,
      reason: name,
      volume: name.optional(),
      backup: name.optional(),
    }),
  ),
});

type Run = z.infer<typeof Backup>;
type Pvc = z.infer<typeof Claim>;

function runPrefix(run: Run) {
  const spec = run.spec;
  const selectors = z.strictObject({
    matchLabels: z.strictObject({ "velero.io/backup": z.literal("enabled") }),
  });
  const location = z.enum(["age", "default"]).parse(spec.storageLocation);
  selectors.parse(spec.labelSelector);
  if (
    spec.includedNamespaces?.join(",") !== "*" ||
    spec.excludedNamespaces !== undefined
  )
    throw new Error("Unexpected namespace selection");
  if (
    spec.resourcePolicy &&
    spec.resourcePolicy.name !== "velero-monthly-volume-policy"
  )
    throw new Error("Unknown volume policy");
  return (
    (location === "age" ? "torvalds/age" : "torvalds") +
    "/backups/backups/" +
    run.metadata.name +
    "/"
  );
}

function selection(claim: Pvc) {
  const { namespace, labels, name: pvc } = claim.metadata;
  const entry = PVC_BACKUP_POLICY.find(
    (p) => p.namespace === namespace && p.name === pvc,
  );
  const enabled = labels["velero.io/backup"] === "enabled";
  if (
    (entry?.backup === "enabled") !== enabled ||
    labels["velero.io/exclude-from-backup"] !== String(!enabled)
  ) {
    throw new Error("Unexpected backup labels for " + namespace + "/" + pvc);
  }
  const exclusion = entry?.monthlySnapshotExclusionLabels;
  if (
    exclusion &&
    !Object.entries(exclusion).every(([k, v]) => labels[k] === v)
  )
    throw new Error("Monthly exclusion labels drifted");
  return {
    claim: namespace + "/" + pvc,
    enabled,
    skipMonthly: exclusion !== undefined,
    volume: claim.spec.volumeName,
    created: Date.parse(claim.metadata.creationTimestamp),
  };
}

function currentRuns(runs: Run[], cutoff: string) {
  const completed = runs.filter(
    (r) =>
      /^(?:6hourly|daily|weekly|monthly)-backup-v2-\d{14}$/u.test(
        r.metadata.name,
      ) && r.status.phase === "Completed",
  );
  if (completed.length === 0) throw new Error("No completed scheduled backups");
  return completed.map((run) => {
    const started = Date.parse(time.parse(run.status.startTimestamp));
    if (started > Date.parse(cutoff))
      throw new Error("Inventory predates a completed backup");
    return {
      started,
      prefix: runPrefix(run),
      name: run.metadata.name,
      monthly: run.spec.resourcePolicy !== undefined,
    };
  });
}

// Compare today's selection to retained runs. A historical inclusion of a
// claim since disabled is reported separately from missing protected data.
export function coverage(
  report: z.infer<typeof Report>,
  claims: Pvc[],
  backups: Run[],
) {
  const runs = currentRuns(backups, report.through);
  const selected = claims.map((claim) => selection(claim));
  const objects = new Map(
    report.records
      .filter((item) => item.IsLatest && item.bucket === "sjerred-velero")
      .map((item) => [item.Key, item]),
  );
  const streams = new Map(
    [...objects.values()]
      .filter((row) => isStream(row.Key))
      .map((row) => [String(row.volume) + "/" + String(row.backup), row]),
  );
  const missingCatalog = runs
    .filter(
      (r) =>
        !objects.has(r.prefix + "velero-backup.json") ||
        !objects.has(r.prefix + r.name + ".tar.gz"),
    )
    .map((r) => r.name);
  return {
    runs: runs.length,
    missingCatalog,
    ...compareClaims(runs, selected, streams),
  };
}

function compareClaims(
  runs: ReturnType<typeof currentRuns>,
  selected: ReturnType<typeof selection>[],
  streams: Map<string, { reason: string }>,
) {
  const missing: string[] = [];
  const held: string[] = [];
  const disabledHistory: string[] = [];
  let expected = 0;
  const pairs = runs.flatMap((r) =>
    selected.filter((p) => p.created <= r.started).map((p) => ({ r, p })),
  );
  for (const { r, p } of pairs) {
    const id = p.claim + "@" + r.name;
    const row = streams.get(String(p.volume) + "/" + r.name);
    if (!p.enabled || (r.monthly && p.skipMonthly)) {
      if (row) disabledHistory.push(id);
      continue;
    }
    expected++;
    if (!row) missing.push(id);
    else if (row.reason !== "retained-root") held.push(id);
  }
  if (expected === 0) throw new Error("No protected PVCs to check");
  return {
    expected,
    found: expected - missing.length,
    missing,
    held,
    disabledHistory,
  };
}

if (import.meta.main) {
  const report = Report.parse(await Bun.file(name.parse(Bun.argv[2])).json());
  const result = coverage(
    report,
    await resources("pvc", Claim),
    await resources("backups.velero.io", Backup),
  );
  console.log(JSON.stringify(result));
  if (
    result.missing.length + result.held.length + result.missingCatalog.length >
    0
  )
    process.exitCode = 1;
}
