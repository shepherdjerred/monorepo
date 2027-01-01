import { test } from "vitest";
import {
  expectPromqlAtHour,
  expectWarningRules,
  podGauge,
} from "./promtool-fixture.ts";
import {
  getSiteHealthRuleGroups,
  SITE_HEALTH_PROBE_STALE_EXPR,
  SITE_HEALTH_REGRESSION_EXPR,
} from "./site-health.ts";

type Run = {
  readonly hour: number;
  readonly checks: Readonly<Record<string, 0 | 1>>;
  /** Hours until a rollout replaces the pod and drops its gauges. */
  readonly lifetime?: number;
};

/** Each daily run lands on its own pod, as it does when workers roll often. */
function runs(observations: readonly Run[]) {
  return observations.flatMap(({ hour, checks, lifetime = 2 }) => {
    const labels = `namespace="temporal",pod="infra-worker-${String(hour)}",site="sjer.red"`;
    return [
      podGauge(
        `site_health_last_run_timestamp_seconds{${labels}}`,
        hour * 3600,
        hour,
        lifetime,
      ),
      ...Object.entries(checks).map(([check, value]) =>
        podGauge(
          `site_health_check_ok{${labels},check="${check}"}`,
          value,
          hour,
          lifetime,
        ),
      ),
    ];
  });
}

const robotsFailing = [
  { labels: '{check="robots_ok", site="sjer.red"}', value: 0 },
];

test("ships annotated alerts wired to the exported PromQL expressions", () => {
  // A hold longer than a pod's lifetime would be reset by every rollout.
  expectWarningRules(getSiteHealthRuleGroups(), "1h", {
    SiteHealthRegression: SITE_HEALTH_REGRESSION_EXPR,
    SiteHealthProbeStale: SITE_HEALTH_PROBE_STALE_EXPR,
  });
});

test("a check failing on two daily runs alerts even after both pods are gone", async () => {
  await expectPromqlAtHour(
    SITE_HEALTH_REGRESSION_EXPR,
    30,
    runs([
      { hour: 0, checks: { root_ok: 1, robots_ok: 0 } },
      { hour: 24, checks: { root_ok: 1, robots_ok: 0 } },
    ]),
    robotsFailing,
  );
});

test.each<{ name: string; observations: readonly Run[] }>([
  {
    name: "one failed run on a new site",
    observations: [{ hour: 24, checks: { robots_ok: 0 } }],
  },
  {
    name: "one failed run followed by a missed run",
    observations: [{ hour: 0, checks: { robots_ok: 0 } }],
  },
  {
    name: "a failure that recovered",
    observations: [
      { hour: 0, checks: { robots_ok: 0 } },
      { hour: 24, checks: { robots_ok: 1 } },
    ],
  },
  {
    name: "a first failure after a good run",
    observations: [
      { hour: 0, checks: { robots_ok: 1 } },
      { hour: 24, checks: { robots_ok: 0 } },
    ],
  },
])("stays quiet for $name", async ({ observations }) => {
  await expectPromqlAtHour(
    SITE_HEALTH_REGRESSION_EXPR,
    30,
    runs(observations),
    [],
  );
});

test("a lingering old pod cannot mask newer failing runs", async () => {
  await expectPromqlAtHour(
    SITE_HEALTH_REGRESSION_EXPR,
    80,
    runs([
      { hour: 0, checks: { robots_ok: 1 }, lifetime: 100 },
      { hour: 24, checks: { robots_ok: 0 }, lifetime: 24 },
      { hour: 48, checks: { robots_ok: 0 }, lifetime: 24 },
      { hour: 72, checks: { robots_ok: 0 }, lifetime: 24 },
    ]),
    robotsFailing,
  );
});

test("the stale alert ignores rollouts and fires after 36h or when absent", async () => {
  const once = runs([{ hour: 0, checks: { root_ok: 1 } }]);
  await expectPromqlAtHour(SITE_HEALTH_PROBE_STALE_EXPR, 30, once, []);
  await expectPromqlAtHour(SITE_HEALTH_PROBE_STALE_EXPR, 37, once, [
    { labels: "{}", value: 37 * 3600 },
  ]);
  await expectPromqlAtHour(SITE_HEALTH_PROBE_STALE_EXPR, 60, once, [
    { labels: "{}", value: 1 },
  ]);
});
