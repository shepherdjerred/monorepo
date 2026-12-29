import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

type Rule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

type StandaloneConsoleSpec = {
  readonly alertPrefix: string;
  readonly displayName: string;
  readonly namespace: string;
  readonly service: string;
  readonly impact: string;
};

type ConsoleDatabaseSpec = {
  readonly alertPrefix: string;
  readonly displayName: string;
  readonly namespace: string;
  readonly statefulset: string;
  readonly impact: string;
};

type Console5xxSpec = {
  readonly alertName: string;
  readonly displayName: string;
  readonly namespace: string;
  readonly counterMetric: string;
};

/**
 * Minimum 5xx / error count over 15 minutes before alerting, so isolated
 * transient errors do not page while sustained server errors do.
 */
export const CONSOLE_5XX_THRESHOLD = 5;

/** Minimum terminal code-review failures over 1 hour before alerting. */
export const CODE_REVIEW_FAILURE_THRESHOLD = 3;

/** Minimum provider cooldown entries over 1 hour before emitting an info alert. */
export const CODE_REVIEW_COOLDOWN_THRESHOLD = 3;

const STANDALONE_CONSOLES: readonly StandaloneConsoleSpec[] = [
  {
    alertPrefix: "Tracker",
    displayName: "Tracker",
    namespace: "tracker",
    service: "tracker",
    impact:
      "interrupting issue tracking, Forum coordination, and toolkit tracker commands",
  },
  {
    alertPrefix: "Experiments",
    displayName: "Experiments",
    namespace: "experiments",
    service: "experiments",
    impact: "interrupting experiment tracking and Hub experiment integration",
  },
  {
    alertPrefix: "Agents",
    displayName: "Agents",
    namespace: "agents",
    service: "agents",
    impact:
      "interrupting agent dispatch, incident sweeps, and device orchestration",
  },
  {
    alertPrefix: "Golink",
    displayName: "Golink",
    namespace: "golink",
    service: "golink",
    impact: "breaking tailnet go/ short-link redirects and link management",
  },
  {
    alertPrefix: "CiCache",
    displayName: "CI Cache",
    namespace: "ci-cache",
    service: "ci-cache",
    impact: "degrading CI build speeds across Turborepo, Gradle, and sccache",
  },
  {
    alertPrefix: "TestEngine",
    displayName: "Test Engine",
    namespace: "test-engine",
    service: "test-engine",
    impact: "interrupting CI test-run ingestion and test analytics",
  },
  {
    alertPrefix: "Charts",
    displayName: "Charts",
    namespace: "charts",
    service: "charts",
    impact: "blocking Helm chart uploads and ArgoCD chart fetches",
  },
];

const CONSOLE_DATABASES: readonly ConsoleDatabaseSpec[] = [
  {
    alertPrefix: "Tracker",
    displayName: "Tracker",
    namespace: "tracker",
    statefulset: "tracker-postgresql",
    impact: "leaving Tracker unable to store or query issues and Forum threads",
  },
  {
    alertPrefix: "Experiments",
    displayName: "Experiments",
    namespace: "experiments",
    statefulset: "experiments-postgresql",
    impact: "leaving Experiments unable to read or record experiment state",
  },
  {
    alertPrefix: "Agents",
    displayName: "Agents",
    namespace: "agents",
    statefulset: "agents-postgresql",
    impact: "leaving Agents unable to persist runs, vitals, or dispatch state",
  },
  {
    alertPrefix: "Golink",
    displayName: "Golink",
    namespace: "golink",
    statefulset: "golink-postgresql",
    impact: "leaving Golink unable to resolve or update short links",
  },
  {
    alertPrefix: "TestEngine",
    displayName: "Test Engine",
    namespace: "test-engine",
    statefulset: "test-engine-postgresql",
    impact: "leaving Test Engine unable to ingest or query CI test runs",
  },
  {
    alertPrefix: "Security",
    displayName: "Security",
    namespace: "alert-dashboard",
    statefulset: "security-postgresql",
    impact: "leaving Hub Security unable to store or query attack-surface data",
  },
  {
    alertPrefix: "Merge",
    displayName: "Merge",
    namespace: "alert-dashboard",
    statefulset: "merge-postgresql",
    impact:
      "leaving Hub Merge Queue unable to coordinate batches and merge trains",
  },
];

const CONSOLE_5XX_RULES: readonly Console5xxSpec[] = [
  {
    alertName: "TrackerHigh5xxRate",
    displayName: "Tracker",
    namespace: "tracker",
    counterMetric: "tracker_requests_total",
  },
  {
    alertName: "ExperimentsHigh5xxRate",
    displayName: "Experiments",
    namespace: "experiments",
    counterMetric: "experiments_http_request_duration_seconds_count",
  },
  {
    alertName: "AgentsHigh5xxRate",
    displayName: "Agents",
    namespace: "agents",
    counterMetric: "agents_http_request_duration_seconds_count",
  },
  {
    alertName: "GolinkHigh5xxRate",
    displayName: "Golink",
    namespace: "golink",
    counterMetric: "golink_http_request_duration_seconds_count",
  },
  {
    alertName: "TestEngineHigh5xxRate",
    displayName: "Test Engine",
    namespace: "test-engine",
    counterMetric: "test_engine_http_request_duration_seconds_count",
  },
  {
    alertName: "ChartsHigh5xxRate",
    displayName: "Charts",
    namespace: "charts",
    counterMetric: "charts_http_requests_total",
  },
];

function buildStandaloneConsoleAvailabilityRules(): Rule[] {
  return STANDALONE_CONSOLES.map((spec) => ({
    alert: `${spec.alertPrefix}Down`,
    annotations: {
      summary: `${spec.displayName} service is down`,
      description: `Prometheus cannot scrape the ${spec.displayName} service in namespace ${spec.namespace}, ${spec.impact}. Check pod status, container logs, and readiness probes in namespace ${spec.namespace}.`,
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `(up{namespace="${spec.namespace}",service="${spec.service}"} == 0) or absent(up{namespace="${spec.namespace}",service="${spec.service}"})`,
    ),
    for: "5m",
    labels: { severity: "warning" },
  }));
}

function buildConsoleDatabaseRules(): Rule[] {
  return CONSOLE_DATABASES.map((spec) => ({
    alert: `${spec.alertPrefix}PostgreSQLNotReady`,
    annotations: {
      summary: `${spec.displayName} PostgreSQL database is not ready`,
      description: escapePrometheusTemplate(
        `The ${spec.statefulset} StatefulSet in namespace ${spec.namespace} has {{ $value }} ready pods (expected 1), ${spec.impact}. Check ${spec.statefulset} pod status, PVC mounts, and PostgreSQL logs.`,
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `kube_statefulset_status_replicas_ready{namespace="${spec.namespace}",statefulset="${spec.statefulset}"} < 1`,
    ),
    for: "5m",
    labels: { severity: "warning" },
  }));
}

function buildConsoleErrorRules(): Rule[] {
  const http5xxRules: Rule[] = CONSOLE_5XX_RULES.map((spec) => ({
    alert: spec.alertName,
    annotations: {
      summary: `${spec.displayName} is returning HTTP 5xx errors`,
      description: escapePrometheusTemplate(
        `${spec.displayName} recorded {{ $value | printf "%.0f" }} HTTP 5xx responses over the last 15 minutes. Check container logs, database connectivity, and recent Errors issues for namespace ${spec.namespace}.`,
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `sum(increase(${spec.counterMetric}{status=~"5.."}[15m])) >= ${String(CONSOLE_5XX_THRESHOLD)}`,
    ),
    for: "5m",
    labels: { severity: "warning" },
  }));

  const ciCacheErrorRule: Rule = {
    alert: "CiCacheRequestErrors",
    annotations: {
      summary: escapePrometheusTemplate(
        "CI Cache {{ $labels.protocol }} requests are failing",
      ),
      description: escapePrometheusTemplate(
        'CI Cache recorded {{ $value | printf "%.0f" }} {{ $labels.protocol }} protocol errors over the last 15 minutes, which can slow or break CI cache reads and writes. Check ci-cache pod logs and disk health on liskov.',
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      `sum by (protocol) (increase(ci_cache_requests_total{outcome="error"}[15m])) >= ${String(CONSOLE_5XX_THRESHOLD)}`,
    ),
    for: "5m",
    labels: { severity: "warning" },
  };

  return [...http5xxRules, ciCacheErrorRule];
}

function buildConsoleAutomationRules(): Rule[] {
  return [
    {
      alert: "CodeReviewFailureRateHigh",
      annotations: {
        summary: "PR code-review checks are failing repeatedly",
        description: escapePrometheusTemplate(
          '{{ $value | printf "%.0f" }} terminal ci/code-review workflows ended in failure over the last hour, blocking pull requests from passing review. Check Temporal code-review workflow runs and provider status in Hub.',
        ),
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum(increase(pr_code_review_outcomes_total{result="failure"}[1h])) >= ${String(CODE_REVIEW_FAILURE_THRESHOLD)}`,
      ),
      for: "10m",
      labels: { severity: "warning", category: "ci" },
    },
    {
      alert: "CodeReviewProviderCooldownsFrequent",
      annotations: {
        summary: escapePrometheusTemplate(
          "Code-review provider {{ $labels.provider }} entered repeated cooldowns",
        ),
        description: escapePrometheusTemplate(
          'Code-review provider {{ $labels.provider }} entered cooldown {{ $value | printf "%.0f" }} times over the last hour, reducing review capacity and shifting load to remaining providers. Check provider rate limits and quotas in Hub.',
        ),
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum by (provider) (increase(pr_code_review_provider_cooldowns_total[1h])) >= ${String(CODE_REVIEW_COOLDOWN_THRESHOLD)}`,
      ),
      for: "10m",
      labels: { severity: "info", category: "ci" },
    },
    {
      alert: "RenovateProposalWorkerUnavailable",
      annotations: {
        summary: "Renovate proposal worker has no available pods",
        description:
          "The Renovate proposal worker deployment in namespace temporal wants replicas but has none available, stalling automated dependency update proposals. Check pod status, container logs, and events in namespace temporal.",
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        '(kube_deployment_spec_replicas{namespace="temporal",deployment=~".*renovate-proposal-worker.*"} > 0) unless on(namespace, deployment) (kube_deployment_status_replicas_available{namespace="temporal",deployment=~".*renovate-proposal-worker.*"} > 0)',
      ),
      for: "5m",
      labels: { severity: "warning", category: "ci" },
    },
  ];
}

/**
 * Availability, database readiness, HTTP 5xx, and automation health rules for
 * first-party consoles that previously lacked dedicated Prometheus alerts.
 *
 * All rules start at `warning` or `info` and are deliberately excluded from
 * `INCIDENT_ALERTNAMES` until they have proved quiet in production.
 */
export function getFirstPartyConsoleRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "first-party-consoles-availability",
      rules: buildStandaloneConsoleAvailabilityRules(),
    },
    {
      name: "first-party-consoles-databases",
      rules: buildConsoleDatabaseRules(),
    },
    {
      name: "first-party-consoles-errors",
      rules: buildConsoleErrorRules(),
    },
    {
      name: "first-party-consoles-automation",
      rules: buildConsoleAutomationRules(),
    },
  ];
}
