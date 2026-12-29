import { expect, test } from "vitest";
import {
  ETCD_SNAPSHOT_STALE_EXPR,
  getEtcdCustomRuleGroups,
} from "./etcd-custom.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./promtool-fixture.ts";

type Run = {
  /** Hour the snapshot was taken. */
  readonly hour: number;
  /** Hours until a rollout replaces the pod and drops its gauge. */
  readonly lifetime: number;
};

/** One series per run, each on its own pod, sampled every five minutes. */
function snapshots(runs: readonly Run[]) {
  return runs.map(({ hour, lifetime }) => {
    const gap = hour === 0 ? "" : `_x${String(hour * 12)} `;
    return {
      series: `etcd_snapshot_last_success_timestamp_seconds{pod="etcd-backup-${String(hour)}"}`,
      values: `${gap}${String(hour * 3600)}+0x${String(lifetime * 12)} stale`,
    };
  });
}

async function expectAge(
  runs: readonly Run[],
  expected: Readonly<Record<string, number | undefined>>,
): Promise<void> {
  await expectPromtoolFixturePass({
    evaluation_interval: "5m",
    tests: [
      {
        interval: "5m",
        input_series: snapshots(runs),
        promql_expr_test: Object.entries(expected).map(([time, value]) => ({
          expr: ETCD_SNAPSHOT_STALE_EXPR,
          eval_time: time,
          exp_samples: value === undefined ? [] : [{ labels: "{}", value }],
        })),
      },
    ],
  });
}

test("ships the evaluated expression", () => {
  const rules = getEtcdCustomRuleGroups().flatMap((group) => group.rules ?? []);
  expect(alertExpression(rules, "EtcdSnapshotStale")).toBe(
    ETCD_SNAPSHOT_STALE_EXPR,
  );
});

test("a rollout right after a snapshot does not alert", async () => {
  await expectAge(
    [
      { hour: 0, lifetime: 1 },
      { hour: 6, lifetime: 1 },
    ],
    { "5h": undefined, "12h": undefined, "19h": undefined },
  );
});

test("alerts once two runs are missed, whether or not the pod survives", async () => {
  for (const lifetime of [1, 100]) {
    await expectAge([{ hour: 0, lifetime }], {
      "13h": undefined,
      "14h": 14 * 3600,
      "40h": 40 * 3600,
    });
  }
});

test("keeps alerting after the last sample leaves the lookback", async () => {
  await expectAge([{ hour: 0, lifetime: 1 }], {
    "48h": 48 * 3600,
    "50h": 1,
  });
});

test("alerts when no snapshot has ever been stored", async () => {
  await expectAge([], { "1h": 1 });
});

test("a new snapshot clears the alert despite an older pod's gauge", async () => {
  await expectAge(
    [
      { hour: 0, lifetime: 60 },
      { hour: 30, lifetime: 1 },
    ],
    { "29h": 29 * 3600, "31h": undefined, "42h": undefined },
  );
});
