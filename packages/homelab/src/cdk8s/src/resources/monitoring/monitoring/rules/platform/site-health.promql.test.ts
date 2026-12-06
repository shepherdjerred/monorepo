import { expect, test } from "vitest";
import { alertExpression, runPromtoolFixture } from "./promtool-fixture.ts";
import {
  getSiteHealthRuleGroups,
  SITE_HEALTH_PROBE_STALE_EXPR,
  SITE_HEALTH_REGRESSION_EXPR,
  SITE_HEALTH_REGRESSION_FOR,
  SITE_HEALTH_STALE_FOR,
  SITE_HEALTH_STALE_SECONDS,
} from "./site-health.ts";

const IDENTITY = 'namespace="temporal",pod="infra-worker-0"';

type SiteObservation = {
  readonly site: string;
  readonly pod?: string;
  readonly checks: Readonly<Record<string, 0 | 1>>;
  /** Seconds since the epoch of the run; later runs win on a shared site. */
  readonly timestamp?: number;
};

const constant = (value: number) => `${String(value)}+0x10`;

function series(observations: readonly SiteObservation[]) {
  return observations.flatMap((obs) => {
    const podLabels =
      obs.pod === undefined
        ? IDENTITY
        : `namespace="temporal",pod="${obs.pod}"`;
    const siteLabels = `${podLabels},site="${obs.site}"`;
    return [
      ...Object.entries(obs.checks).map(([check, value]) => ({
        series: `site_health_check_ok{${siteLabels},check="${check}"}`,
        values: constant(value),
      })),
      {
        series: `site_health_last_run_timestamp_seconds{${siteLabels}}`,
        values: constant(obs.timestamp ?? 100),
      },
    ];
  });
}

const sample = (site: string, check: string, pod = "infra-worker-0") => ({
  labels: `{__name__="site_health_check_ok", check="${check}", namespace="temporal", pod="${pod}", site="${site}"}`,
  value: 0,
});

async function evaluate(
  observations: readonly SiteObservation[],
  expectations: Readonly<
    Record<string, readonly { labels: string; value: number }[]>
  >,
) {
  await runPromtoolFixture({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: series(observations),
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

test("ships annotated alerts wired to the exported PromQL expressions", () => {
  const rules = getSiteHealthRuleGroups().flatMap((group) => group.rules ?? []);
  expect(rules.map((rule) => rule.alert)).toEqual([
    "SiteHealthRegression",
    "SiteHealthProbeStale",
  ]);
  expect(alertExpression(rules, "SiteHealthRegression")).toBe(
    SITE_HEALTH_REGRESSION_EXPR,
  );
  expect(alertExpression(rules, "SiteHealthProbeStale")).toBe(
    SITE_HEALTH_PROBE_STALE_EXPR,
  );
  for (const rule of rules) {
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.labels).toEqual({ severity: "warning" });
  }
  expect(SITE_HEALTH_REGRESSION_FOR).toBe("25h");
  expect(SITE_HEALTH_STALE_FOR).toBe("25h");
  expect(SITE_HEALTH_STALE_SECONDS).toBe(36 * 3600);
});

test("a healthy run alerts nothing", async () => {
  await evaluate(
    [
      {
        site: "sjer.red",
        checks: { root_ok: 1, robots_ok: 1, not_found_ok: 1 },
      },
      {
        site: "wiki.sjer.red",
        checks: { root_ok: 1, llms_ok: 1 },
      },
    ],
    { [SITE_HEALTH_REGRESSION_EXPR]: [] },
  );
});

test("a failed check emits one regression sample naming site and check", async () => {
  await evaluate(
    [
      {
        site: "sjer.red",
        checks: { root_ok: 1, robots_ok: 0, not_found_ok: 0 },
      },
      {
        site: "wiki.sjer.red",
        checks: { root_ok: 1, llms_ok: 1 },
      },
    ],
    {
      [SITE_HEALTH_REGRESSION_EXPR]: [
        sample("sjer.red", "robots_ok"),
        sample("sjer.red", "not_found_ok"),
      ],
    },
  );
});

test("only the newest pod's verdict counts across an infra-worker rollout", async () => {
  await evaluate(
    [
      {
        site: "sjer.red",
        pod: "infra-worker-old",
        checks: { root_ok: 0, robots_ok: 1 },
        timestamp: 100,
      },
      {
        site: "sjer.red",
        pod: "infra-worker-new",
        checks: { root_ok: 1, robots_ok: 1 },
        timestamp: 200,
      },
    ],
    { [SITE_HEALTH_REGRESSION_EXPR]: [] },
  );

  await evaluate(
    [
      {
        site: "sjer.red",
        pod: "infra-worker-old",
        checks: { root_ok: 1, robots_ok: 1 },
        timestamp: 100,
      },
      {
        site: "sjer.red",
        pod: "infra-worker-new",
        checks: { root_ok: 1, robots_ok: 0 },
        timestamp: 200,
      },
    ],
    {
      [SITE_HEALTH_REGRESSION_EXPR]: [
        sample("sjer.red", "robots_ok", "infra-worker-new"),
      ],
    },
  );
});

test("the stale alert fires when observations are older than 36h or absent", async () => {
  // Series values are seconds since epoch; evaluation is at t=300 s.
  await evaluate(
    [
      {
        site: "sjer.red",
        checks: { root_ok: 1 },
        timestamp: -140_000,
      },
    ],
    { [SITE_HEALTH_PROBE_STALE_EXPR]: [{ labels: "{}", value: 140_300 }] },
  );

  await evaluate(
    [
      {
        site: "sjer.red",
        checks: { root_ok: 1 },
        timestamp: 100,
      },
    ],
    { [SITE_HEALTH_PROBE_STALE_EXPR]: [] },
  );

  await evaluate([], {
    [SITE_HEALTH_PROBE_STALE_EXPR]: [{ labels: "{}", value: 1 }],
  });
});
