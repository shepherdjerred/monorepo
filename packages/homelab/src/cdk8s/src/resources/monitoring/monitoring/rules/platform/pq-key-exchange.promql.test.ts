import { expect, test } from "vitest";
import {
  getPqKeyExchangeRuleGroups,
  PQ_KEY_EXCHANGE_REGRESSED_EXPR,
  PQ_PROBE_BAD_RUN_FOR,
  PQ_PROBE_FAILED_EXPR,
  PQ_PROBE_STALE_EXPR,
} from "./pq-key-exchange.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./promtool-fixture.ts";

const IDENTITY = 'namespace="temporal",pod="infra-worker-0"';

type Probe = {
  readonly endpoint: string;
  readonly pod?: string;
  readonly expected: 0 | 1;
  readonly success: 0 | 1;
  readonly postQuantum: 0 | 1;
  /** Seconds since the epoch of the run; later runs win on a shared endpoint. */
  readonly timestamp?: number;
};

const constant = (value: number) => `${String(value)}+0x10`;

function series(probes: readonly Probe[]) {
  return probes.flatMap((probe) => {
    const labels = `${probe.pod === undefined ? IDENTITY : `namespace="temporal",pod="${probe.pod}"`},probe_endpoint="${probe.endpoint}"`;
    return [
      {
        series: `pq_probe_expected_post_quantum{${labels}}`,
        values: constant(probe.expected),
      },
      {
        series: `pq_probe_success{${labels}}`,
        values: constant(probe.success),
      },
      {
        series: `pq_probe_post_quantum{${labels}}`,
        values: constant(probe.postQuantum),
      },
      {
        series: `pq_probe_last_run_timestamp_seconds{${labels}}`,
        values: constant(probe.timestamp ?? 100),
      },
    ];
  });
}

const sample = (endpoint: string, pod = "infra-worker-0") => ({
  labels: `{__name__="pq_probe_expected_post_quantum", namespace="temporal", pod="${pod}", probe_endpoint="${endpoint}"}`,
  value: 1,
});

async function expectEvaluated(
  probes: readonly Probe[],
  expectations: Readonly<
    Record<string, readonly { labels: string; value: number }[]>
  >,
) {
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: series(probes),
        promql_expr_test: Object.entries(expectations).map(
          ([expr, samples]) => ({
            expr,
            eval_time: "5m",
            exp_samples: samples,
          }),
        ),
      },
    ],
  });
}

const none = {
  [PQ_KEY_EXCHANGE_REGRESSED_EXPR]: [],
  [PQ_PROBE_FAILED_EXPR]: [],
} as const;

test("ships three annotated alerts that evaluate the exported expressions", () => {
  const rules = getPqKeyExchangeRuleGroups().flatMap(
    (group) => group.rules ?? [],
  );
  expect(rules.map((rule) => rule.alert)).toEqual([
    "PqKeyExchangeRegressed",
    "PqKeyExchangeProbeFailed",
    "PqKeyExchangeProbeStale",
  ]);
  expect(alertExpression(rules, "PqKeyExchangeRegressed")).toBe(
    PQ_KEY_EXCHANGE_REGRESSED_EXPR,
  );
  expect(alertExpression(rules, "PqKeyExchangeProbeFailed")).toBe(
    PQ_PROBE_FAILED_EXPR,
  );
  expect(alertExpression(rules, "PqKeyExchangeProbeStale")).toBe(
    PQ_PROBE_STALE_EXPR,
  );
  for (const rule of rules) {
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.labels).toEqual({ severity: "warning" });
  }
  // The schedule runs every 15 minutes: a bad verdict must persist across a
  // second run before it alerts.
  expect(PQ_PROBE_BAD_RUN_FOR).toBe("20m");
});

test("a healthy run alerts nothing", async () => {
  await expectEvaluated(
    [
      { endpoint: "edge", expected: 1, success: 1, postQuantum: 1 },
      { endpoint: "vendor", expected: 0, success: 1, postQuantum: 0 },
    ],
    none,
  );
});

test("an expected-PQ endpoint negotiating a classical group regresses", async () => {
  await expectEvaluated(
    [
      { endpoint: "edge", expected: 1, success: 1, postQuantum: 0 },
      { endpoint: "vendor", expected: 0, success: 1, postQuantum: 0 },
    ],
    {
      [PQ_KEY_EXCHANGE_REGRESSED_EXPR]: [sample("edge")],
      [PQ_PROBE_FAILED_EXPR]: [],
    },
  );
});

test("an expected-PQ endpoint that cannot be probed is a probe failure, not a regression", async () => {
  await expectEvaluated(
    [
      { endpoint: "edge", expected: 1, success: 0, postQuantum: 0 },
      { endpoint: "vendor", expected: 0, success: 0, postQuantum: 0 },
    ],
    {
      [PQ_KEY_EXCHANGE_REGRESSED_EXPR]: [],
      [PQ_PROBE_FAILED_EXPR]: [sample("edge")],
    },
  );
});

test("a classical-accepted endpoint that starts negotiating a hybrid group alerts nothing", async () => {
  await expectEvaluated(
    [{ endpoint: "vendor", expected: 0, success: 1, postQuantum: 1 }],
    none,
  );
});

test("only the newest pod's verdict counts across a worker rollout", async () => {
  await expectEvaluated(
    [
      {
        endpoint: "edge",
        pod: "infra-worker-old",
        expected: 1,
        success: 1,
        postQuantum: 0,
        timestamp: 100,
      },
      {
        endpoint: "edge",
        pod: "infra-worker-new",
        expected: 1,
        success: 1,
        postQuantum: 1,
        timestamp: 200,
      },
    ],
    none,
  );
  await expectEvaluated(
    [
      {
        endpoint: "edge",
        pod: "infra-worker-old",
        expected: 1,
        success: 1,
        postQuantum: 1,
        timestamp: 100,
      },
      {
        endpoint: "edge",
        pod: "infra-worker-new",
        expected: 1,
        success: 1,
        postQuantum: 0,
        timestamp: 200,
      },
    ],
    {
      [PQ_KEY_EXCHANGE_REGRESSED_EXPR]: [sample("edge", "infra-worker-new")],
      [PQ_PROBE_FAILED_EXPR]: [],
    },
  );
});

test("the stale alert fires when the newest observation is over an hour old, or absent", async () => {
  // Series values are seconds since the epoch; evaluation is at t=300 s.
  await expectEvaluated(
    [
      {
        endpoint: "edge",
        expected: 1,
        success: 1,
        postQuantum: 1,
        timestamp: -7200,
      },
    ],
    { [PQ_PROBE_STALE_EXPR]: [{ labels: "{}", value: 7500 }] },
  );
  await expectEvaluated(
    [{ endpoint: "edge", expected: 1, success: 1, postQuantum: 1 }],
    { [PQ_PROBE_STALE_EXPR]: [] },
  );
  await expectEvaluated([], {
    [PQ_PROBE_STALE_EXPR]: [{ labels: "{}", value: 1 }],
  });
});
