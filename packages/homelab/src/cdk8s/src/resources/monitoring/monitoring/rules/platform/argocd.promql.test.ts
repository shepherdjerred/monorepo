import { test } from "vitest";
import { getArgoCDRuleGroups } from "./argocd.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./promtool-fixture.ts";

const DRIFT_HOURS = 15 * 24;

test("ArgoAppNotSynced survives label changes and ignores apps that synced", async () => {
  const expr = alertExpression(
    getArgoCDRuleGroups().flatMap((group) => group.rules ?? []),
    "ArgoAppNotSynced",
  );
  await expectPromtoolFixturePass({
    evaluation_interval: "1h",
    tests: [
      {
        interval: "1h",
        input_series: [
          // Out of sync throughout, but a release changes a label halfway.
          {
            series:
              'argocd_app_info{name="drifted",sync_status="OutOfSync",health_status="Healthy"}',
            values: "1x180 stale",
          },
          {
            series:
              'argocd_app_info{name="drifted",sync_status="OutOfSync",health_status="Progressing"}',
            values: "_x180 1x200",
          },
          // Out of sync now, but briefly in sync five days ago.
          {
            series: 'argocd_app_info{name="recovered",sync_status="OutOfSync"}',
            values: "1x240 stale _x3 1x140",
          },
          {
            series: 'argocd_app_info{name="recovered",sync_status="Synced"}',
            values: "_x240 1x2 stale",
          },
          {
            series: 'argocd_app_info{name="healthy",sync_status="Synced"}',
            values: "1x380",
          },
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: `${String(DRIFT_HOURS)}h`,
            exp_samples: [{ labels: '{name="drifted"}', value: 1 }],
          },
        ],
      },
    ],
  });
});
