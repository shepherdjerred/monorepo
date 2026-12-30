import { expect, test } from "vitest";
import { expectPromtoolCheckAndTestPass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import {
  DELIVERY_CONTENT_BARRIER_STUCK_SECONDS,
  DELIVERY_DESIRED_VERSION_LAG_SECONDS,
  DELIVERY_QUEUE_STALL_SECONDS,
  deliveryAlertRules,
} from "./monitoring.ts";

const target = 'namespace="delivery",service="delivery"';
const ALERTS = new Set([
  "DeliveryRecoveryRequired",
  "DeliveryQueueStalled",
  "DeliveryDesiredVersionLag",
  "DeliveryRecoveryIntentsPending",
  "DeliveryPlatformLockStranded",
  "DeliveryContentBarrierStuck",
  "DeliveryStaleOwnershipReleased",
  "DeliveryPromotionSourceHeld",
]);

/** Undo the Helm escaping so Prometheus sees the templates the cluster renders. */
function unescapeHelm(value: string) {
  return value.replaceAll('{{ "{{" }}', "{{").replaceAll('{{ "}}" }}', "}}");
}

function renderedRules(annotations: boolean) {
  return {
    groups: [
      {
        name: "delivery-control-plane",
        rules: deliveryAlertRules(true)
          .filter((rule) => ALERTS.has(rule.alert))
          .map((rule) => ({
            alert: rule.alert,
            expr: rule.expr.value,
            for: rule.for,
            labels: rule.labels,
            ...(annotations
              ? {
                  annotations: Object.fromEntries(
                    Object.entries(rule.annotations).map(([key, value]) => [
                      key,
                      unescapeHelm(value),
                    ]),
                  ),
                }
              : {}),
          })),
      },
    ],
  };
}

const holder = (
  environment: string,
  service: string,
  selfHosted: boolean,
  values: string,
) => ({
  series: `delivery_recovery_required_deployments{${target},environment="${environment}",service_id="${service}",self_hosted="${String(selfHosted)}"}`,
  values,
});
const held = (environment: string, service: string, selfHosted: boolean) => ({
  exp_labels: {
    severity: "warning",
    environment,
    service_id: service,
    self_hosted: String(selfHosted),
  },
});
const wait = (environment: string, values: string, namespace = "delivery") => ({
  series: `delivery_queued_oldest_seconds{namespace="${namespace}",service="delivery",environment="${environment}"}`,
  values,
});
const stalled = (environment: string) => ({
  exp_labels: { severity: "warning", environment },
});
const desiredLag = (
  environment: string,
  values: string,
  namespace = "delivery",
) => ({
  series: `delivery_desired_version_lag_seconds{namespace="${namespace}",service="delivery",environment="${environment}",service_id="${environment.split("/")[0] ?? ""}"}`,
  values,
});
const lagging = (environment: string) => ({
  exp_labels: {
    severity: "warning",
    environment,
    service_id: environment.split("/")[0] ?? "",
  },
});
const platformLock = (
  environment: string,
  owner: {
    status: string;
    recoveryRequired?: boolean;
    producerBarrier?: boolean;
    namespace?: string;
  },
  values: string,
) => ({
  series: `delivery_platform_lock_held_seconds{namespace="${owner.namespace ?? "delivery"}",service="delivery",environment="${environment}",service_id="${environment.split("/")[0] ?? ""}",holder_status="${owner.status}",recovery_required="${String(owner.recoveryRequired ?? false)}",producer_barrier="${String(owner.producerBarrier ?? false)}"}`,
  values,
});
const sweptOwnership = (
  kind: string,
  values: string,
  namespace = "delivery",
) => ({
  series: `delivery_stale_ownership_released_total{namespace="${namespace}",service="delivery",kind="${kind}"}`,
  values,
});
const stranded = (environment: string, status: string) => ({
  exp_labels: {
    severity: "warning",
    environment,
    service_id: environment.split("/")[0] ?? "",
    holder_status: status,
  },
});
const contentBarrier = (
  environment: string,
  intentStatus: string,
  values: string,
  namespace = "delivery",
) => ({
  series: `delivery_content_barrier_held_seconds{namespace="${namespace}",service="delivery",environment="${environment}",service_id="${environment.split("/")[0] ?? ""}",intent_status="${intentStatus}"}`,
  values,
});
const stuckBarrier = (environment: string, intentStatus: string) => ({
  exp_labels: {
    severity: "warning",
    environment,
    service_id: environment.split("/")[0] ?? "",
    intent_status: intentStatus,
  },
});

const monitorState = (
  environment: string,
  state: string,
  values: string,
  { source = true, pod = "delivery-1" } = {},
) => ({
  series: `delivery_monitor_state{${target},pod="${pod}",environment="${environment}",state="${state}",promotion_source="${String(source)}"}`,
  values,
});

const sourceHeldAt = (evalTime: string, environments: string[]) => ({
  alertname: "DeliveryPromotionSourceHeld",
  eval_time: evalTime,
  exp_alerts: environments.map((environment) => stalled(environment)),
});

function promotionSourceHeldPromtoolCases() {
  return [
    {
      name: "only a promotion source watched for six hours alerts, until it settles",
      interval: "1m",
      input_series: [
        monitorState("held/beta", "watching", "1x380 stale"),
        monitorState("held/beta", "settled", "_x381 1x30"),
        monitorState("plain/prod", "watching", "1x500", { source: false }),
      ],
      alert_rule_test: [
        sourceHeldAt("5h58m", []),
        sourceHeldAt("6h1m", ["held/beta"]),
        sourceHeldAt("6h25m", []),
      ],
    },
    {
      name: "a Delivery restart does not start the wait again",
      interval: "1m",
      input_series: [
        monitorState("held/beta", "watching", "1x180 stale"),
        monitorState("held/beta", "watching", "_x186 1x300", {
          pod: "delivery-2",
        }),
      ],
      alert_rule_test: [sourceHeldAt("6h1m", ["held/beta"])],
    },
    {
      name: "two watches with a settled one between them do not add up",
      interval: "1m",
      input_series: [
        monitorState("busy/beta", "watching", "1x180 stale _x3 1x400"),
        monitorState("busy/beta", "settled", "_x181 1x2 stale"),
      ],
      alert_rule_test: [
        sourceHeldAt("6h5m", []),
        sourceHeldAt("9h30m", ["busy/beta"]),
      ],
    },
  ];
}

function recoveryRequiredPromtoolCases() {
  return [
    {
      name: "a self-hosted holder alerts in five minutes, any other once automatic recovery had its chance",
      interval: "1m",
      input_series: [
        holder("delivery/prod", "delivery", true, "1x60"),
        holder("woodpecker/prod", "woodpecker", false, "_x10 1x50"),
        // Settled by an automatic attempt before the hold passes.
        holder("scout/beta", "scout", false, "1x25 _x35"),
        {
          series: `delivery_recovery_required_deployments{namespace="other",service="delivery",environment="x/prod",service_id="x",self_hosted="true"}`,
          values: "1x60",
        },
      ],
      alert_rule_test: [
        {
          alertname: "DeliveryRecoveryRequired",
          eval_time: "4m",
          exp_alerts: [],
        },
        {
          alertname: "DeliveryRecoveryRequired",
          eval_time: "8m",
          exp_alerts: [held("delivery/prod", "delivery", true)],
        },
        {
          alertname: "DeliveryRecoveryRequired",
          eval_time: "39m",
          exp_alerts: [held("delivery/prod", "delivery", true)],
        },
        {
          alertname: "DeliveryRecoveryRequired",
          eval_time: "45m",
          exp_alerts: [
            held("delivery/prod", "delivery", true),
            held("woodpecker/prod", "woodpecker", false),
          ],
        },
      ],
    },
  ];
}

function recoveryIntentsPromtoolCases() {
  return [
    {
      name: "orphaned recovery intents alert after an hour when recovery-required count is absent",
      interval: "1m",
      input_series: [
        {
          series: `delivery_independent_recoveries_pending{${target}}`,
          values: "0x10 2x80",
        },
      ],
      alert_rule_test: [
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "60m",
          exp_alerts: [],
        },
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "75m",
          exp_alerts: [{ exp_labels: { severity: "warning" } }],
        },
      ],
    },
    {
      name: "orphaned recovery intents alert after an hour when recovery-required count is zero",
      interval: "1m",
      input_series: [
        {
          series: `delivery_independent_recoveries_pending{${target}}`,
          values: "0x10 1x80",
        },
        holder("delivery/prod", "delivery", true, "0x90"),
      ],
      alert_rule_test: [
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "60m",
          exp_alerts: [],
        },
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "75m",
          exp_alerts: [{ exp_labels: { severity: "warning" } }],
        },
      ],
    },
    {
      name: "recovery intents pending while a deployment is actively recovery-required stay suppressed",
      interval: "1m",
      input_series: [
        {
          series: `delivery_independent_recoveries_pending{${target}}`,
          values: "2x90",
        },
        holder("woodpecker/prod", "woodpecker", false, "1x90"),
      ],
      alert_rule_test: [
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "75m",
          exp_alerts: [],
        },
      ],
    },
    {
      name: "a recovery intent that settles within the hour never alerts",
      interval: "1m",
      input_series: [
        {
          series: `delivery_independent_recoveries_pending{${target}}`,
          values: "1x40 0x50",
        },
      ],
      alert_rule_test: [
        {
          alertname: "DeliveryRecoveryIntentsPending",
          eval_time: "85m",
          exp_alerts: [],
        },
      ],
    },
  ];
}

test("stalled-dispatch alerts fire on held targets, queue age and stranded platform locks, not on cleared or fresh waits", async () => {
  const start = DELIVERY_QUEUE_STALL_SECONDS - 600;
  // Validates the annotation templates; the unit tests below compare labels only.
  await expectPromtoolCheckAndTestPass({
    prefix: "delivery-promql-",
    templatedRules: renderedRules(true),
    testRules: renderedRules(false),
    tests: [
      ...recoveryRequiredPromtoolCases(),
      {
        name: "a queue alerts after the stall threshold holds, and a claim clears it",
        interval: "1m",
        // Each wait grows a minute per minute from ten minutes under the threshold.
        input_series: [
          wait("delivery-control-plane/prod", `${String(start)}+60x60`),
          wait("arcade/prod", `${String(start)}+60x15 _x45`),
          wait("tsmc/prod", "600+60x60"),
          wait("other/prod", `${String(start)}+60x60`, "elsewhere"),
        ],
        alert_rule_test: [
          {
            alertname: "DeliveryQueueStalled",
            eval_time: "15m",
            exp_alerts: [],
          },
          {
            alertname: "DeliveryQueueStalled",
            eval_time: "25m",
            exp_alerts: [stalled("delivery-control-plane/prod")],
          },
        ],
      },
      {
        name: "desired version lag alerts after 2h held for 10m and clears when deployment catches up",
        interval: "1m",
        input_series: [
          desiredLag(
            "starlight-karma-bot/prod",
            `${String(DELIVERY_DESIRED_VERSION_LAG_SECONDS - 600)}+60x40`,
          ),
          desiredLag(
            "arcade/prod",
            `${String(DELIVERY_DESIRED_VERSION_LAG_SECONDS - 600)}+60x15 _x25`,
          ),
          desiredLag("blog/prod", "600+60x40"),
          desiredLag(
            "other/prod",
            `${String(DELIVERY_DESIRED_VERSION_LAG_SECONDS - 600)}+60x40`,
            "elsewhere",
          ),
        ],
        alert_rule_test: [
          {
            alertname: "DeliveryDesiredVersionLag",
            eval_time: "15m",
            exp_alerts: [],
          },
          {
            alertname: "DeliveryDesiredVersionLag",
            eval_time: "25m",
            exp_alerts: [lagging("starlight-karma-bot/prod")],
          },
        ],
      },
      ...recoveryIntentsPromtoolCases(),
      ...promotionSourceHeldPromtoolCases(),
      {
        name: "a settled holder that keeps the platform lock alerts; running, recovering and barrier holders do not",
        interval: "1m",
        // Only one row can hold the lock; each series is its own scenario.
        input_series: [
          platformLock(
            "delivery-control-plane/prod",
            { status: "failed" },
            "60+60x30",
          ),
          platformLock(
            "tofu-github/prod",
            { status: "canceled" },
            "60+60x3 _x27",
          ),
          platformLock(
            "tofu-cloudflare/prod",
            { status: "running" },
            "60+60x30",
          ),
          platformLock(
            "cluster-admission/prod",
            { status: "failed", recoveryRequired: true },
            "60+60x30",
          ),
          platformLock(
            "blog/prod",
            { status: "failed", producerBarrier: true },
            "60+60x30",
          ),
          platformLock(
            "tofu-arr/prod",
            { status: "failed", namespace: "elsewhere" },
            "60+60x30",
          ),
        ],
        alert_rule_test: [
          {
            alertname: "DeliveryPlatformLockStranded",
            eval_time: "4m",
            exp_alerts: [],
          },
          {
            alertname: "DeliveryPlatformLockStranded",
            eval_time: "10m",
            exp_alerts: [stranded("delivery-control-plane/prod", "failed")],
          },
        ],
      },
      {
        name: "a sweep release alerts for an hour by kind; an unchanged counter does not",
        interval: "1m",
        input_series: [
          sweptOwnership("platform_lock", "0x10 1x100"),
          sweptOwnership("target_lock", "2x110"),
          sweptOwnership("active_deployment", "0x10 1x100", "elsewhere"),
        ],
        alert_rule_test: [
          {
            alertname: "DeliveryStaleOwnershipReleased",
            eval_time: "5m",
            exp_alerts: [],
          },
          {
            alertname: "DeliveryStaleOwnershipReleased",
            eval_time: "15m",
            exp_alerts: [
              {
                exp_labels: { severity: "warning", kind: "platform_lock" },
              },
            ],
          },
          {
            alertname: "DeliveryStaleOwnershipReleased",
            eval_time: "100m",
            exp_alerts: [],
          },
        ],
      },
      {
        name: "a content barrier alerts past 900s while pending or after 5m once settled without restoration",
        interval: "1m",
        input_series: [
          contentBarrier(
            "resume/prod",
            "pending",
            `${String(DELIVERY_CONTENT_BARRIER_STUCK_SECONDS - 180)}+60x20`,
          ),
          contentBarrier("blog/prod", "pending", "60+60x8 _x15"),
          contentBarrier("storm-forum/prod", "succeeded", "10+60x20"),
          contentBarrier("other/prod", "succeeded", "10+60x20", "elsewhere"),
        ],
        alert_rule_test: [
          {
            alertname: "DeliveryContentBarrierStuck",
            eval_time: "4m",
            exp_alerts: [],
          },
          {
            alertname: "DeliveryContentBarrierStuck",
            eval_time: "6m",
            exp_alerts: [stuckBarrier("storm-forum/prod", "succeeded")],
          },
          {
            alertname: "DeliveryContentBarrierStuck",
            eval_time: "12m",
            exp_alerts: [
              stuckBarrier("resume/prod", "pending"),
              stuckBarrier("storm-forum/prod", "succeeded"),
            ],
          },
        ],
      },
    ],
  });
});

test("the recovery alert describes the lock scope for each holder and names the recovery commands", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryRecoveryRequired",
  );
  expect(unescapeHelm(rule?.annotations.summary ?? "")).toBe(
    "{{ $labels.environment }} requires Delivery recovery",
  );
  expect(rule?.annotations.message).toContain(
    "toolkit deploy recover <DEPLOYMENT_ID>",
  );
  expect(rule?.annotations.message).toContain("--operation-id");
  expect(rule?.annotations.message).toContain("toolkit deploy workers recover");
  expect(
    deliveryAlertRules(true)
      .filter((candidate) => candidate.alert === "DeliveryRecoveryRequired")
      .map((candidate) => candidate.for),
  ).toEqual(["5m", "30m"]);
  const message = unescapeHelm(rule?.annotations.message ?? "");
  expect(message).toContain(
    '{{ if eq $labels.self_hosted "true" }}It holds the global dispatch barrier (D8).',
  );
  expect(message).toContain(
    "{{ else }}It holds the affected target. If it holds the shared platform lock",
  );
});

test("the stale ownership alert names the audit action that identifies the leaking deployment", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryStaleOwnershipReleased",
  );
  expect(rule?.annotations.message).toContain(
    "deployment.stale_ownership_released",
  );
});

test("the stranded platform lock alert names its holder and consequence", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryPlatformLockStranded",
  );
  expect(rule?.annotations.message).toContain("platform lock");
  expect(rule?.annotations.message).toContain("BUSY");
  expect(rule?.annotations).toMatchObject({
    runbook_url: expect.stringContaining(
      "respond-to-a-stalled-delivery-dispatch",
    ),
  });
});

test("the stuck content barrier alert names BUSY claims, pending intent lookup and restoration", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryContentBarrierStuck",
  );
  expect(rule?.annotations.message).toContain("BUSY");
  expect(rule?.annotations.message).toContain("producerBarrierHeld");
  expect(rule?.annotations.message).toContain("content-delivery-recovery.ts");
});

test("the held promotion source alert says releases wait and an operator can start one", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryPromotionSourceHeld",
  );
  expect(rule?.for).toBe("6h");
  expect(rule?.annotations.message).toContain(
    "newer automatic releases there are waiting",
  );
  expect(rule?.annotations.message).toContain(
    "An operator can start a newer release there now",
  );
});

test("the desired version lag alert names status inspection and the stalled-dispatch runbook", () => {
  const rule = deliveryAlertRules(true).find(
    (candidate) => candidate.alert === "DeliveryDesiredVersionLag",
  );
  expect(rule?.for).toBe("10m");
  expect(unescapeHelm(rule?.annotations.summary ?? "")).toContain("2 hours");
  expect(rule?.annotations.message).toContain("toolkit deploy status --json");
  expect(rule?.annotations).toMatchObject({
    runbook_url: expect.stringContaining(
      "respond-to-a-stalled-delivery-dispatch",
    ),
  });
});
