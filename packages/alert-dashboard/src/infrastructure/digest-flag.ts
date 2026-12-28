import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
  type InitFeatureFlagsOptions,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import {
  createFlagMetricsRecorder,
  type FlagMetricsRecorder,
} from "@shepherdjerred/feature-flags/observability.ts";
import { OPS_MAILBOXES } from "@shepherdjerred/ops-model/email/mailbox.ts";
import {
  DEFAULT_MERGE_TRAIN_CONFIG,
  type MergeTrainConfig,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";

const TARGETING_KEY = "alert-dashboard";

const DEFINITION = {
  agentsConsoleHidden: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-agents-console-hidden"),
    names: { flag: "alert-dashboard-agents-console-hidden" },
  },
  ciJobsEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-ci-jobs-enabled"),
    names: { flag: "alert-dashboard-ci-jobs-enabled" },
  },
  hubGraphsEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-hub-graphs-enabled"),
    names: { flag: "alert-dashboard-hub-graphs-enabled" },
  },
  renovateGroupingEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-renovate-grouping-enabled"),
    names: { flag: "alert-dashboard-renovate-grouping-enabled" },
  },
  alertEmailEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-email-enabled"),
    names: { flag: "alert-dashboard-email-enabled" },
  },
  dailyDigestQuietClear: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("alert-dashboard-daily-digest-quiet-clear"),
    names: { flag: "alert-dashboard-daily-digest-quiet-clear" },
  },
  incidentEmailFrom: {
    schema: flagValueSchema("alert-dashboard-incident-email-from"),
    sources: ["flag", "default"],
    default: OPS_MAILBOXES.alerts.from,
    names: { flag: "alert-dashboard-incident-email-from" },
  },
  incidentEmailTo: {
    schema: flagValueSchema("alert-dashboard-incident-email-to"),
    sources: ["flag", "default"],
    default: OPS_MAILBOXES.alerts.to,
    names: { flag: "alert-dashboard-incident-email-to" },
  },
  digestEmailFrom: {
    schema: flagValueSchema("alert-dashboard-digest-email-from"),
    sources: ["flag", "default"],
    default: OPS_MAILBOXES.digests.from,
    names: { flag: "alert-dashboard-digest-email-from" },
  },
  digestEmailTo: {
    schema: flagValueSchema("alert-dashboard-digest-email-to"),
    sources: ["flag", "default"],
    default: OPS_MAILBOXES.digests.to,
    names: { flag: "alert-dashboard-digest-email-to" },
  },
  mergeTrainEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    // Off without Flags, though production is on: Woodpecker then runs full
    // checks on every PR, and Hub must land PRs one batch at a time to match.
    default: DEFAULT_MERGE_TRAIN_CONFIG.enabled,
    names: { flag: "merge-train-enabled" },
  },
  mergeTrainFlakeRetryEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("merge-train-flake-retry-enabled"),
    names: { flag: "merge-train-flake-retry-enabled" },
  },
  mergeTrainEjectEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("merge-train-eject-enabled"),
    names: { flag: "merge-train-eject-enabled" },
  },
  mergeTrainSettings: {
    schema: flagValueSchema("merge-train-settings"),
    sources: ["flag", "default"],
    default: JSON.stringify({
      coalesceWindowSeconds: DEFAULT_MERGE_TRAIN_CONFIG.coalesceWindowSeconds,
      maxBatchSize: DEFAULT_MERGE_TRAIN_CONFIG.maxBatchSize,
      maxPrsPerTrain: DEFAULT_MERGE_TRAIN_CONFIG.maxPrsPerTrain,
      speculativeOverlap: DEFAULT_MERGE_TRAIN_CONFIG.speculativeOverlap,
      trainFirst: DEFAULT_MERGE_TRAIN_CONFIG.trainFirst,
    }),
    names: { flag: "merge-train-settings" },
  },
  agentOwnerWakeupEnabled: {
    schema: z.boolean(),
    sources: ["flag", "default"],
    default: managedBooleanDefault("agent-owner-wakeup-enabled"),
    names: { flag: "agent-owner-wakeup-enabled" },
  },
} as const;

function createResolver() {
  return defineConfig({
    definition: DEFINITION,
    sources: {
      flag: createFlagConfigSource({
        targetingKey: TARGETING_KEY,
        kinds: {
          agentsConsoleHidden: "boolean",
          ciJobsEnabled: "boolean",
          hubGraphsEnabled: "boolean",
          renovateGroupingEnabled: "boolean",
          alertEmailEnabled: "boolean",
          dailyDigestQuietClear: "boolean",
          incidentEmailFrom: flagValueKind(
            "alert-dashboard-incident-email-from",
          ),
          incidentEmailTo: flagValueKind("alert-dashboard-incident-email-to"),
          digestEmailFrom: flagValueKind("alert-dashboard-digest-email-from"),
          digestEmailTo: flagValueKind("alert-dashboard-digest-email-to"),
          mergeTrainEnabled: "boolean",
          mergeTrainFlakeRetryEnabled: "boolean",
          mergeTrainEjectEnabled: "boolean",
          mergeTrainSettings: flagValueKind("merge-train-settings"),
          agentOwnerWakeupEnabled: "boolean",
        },
      }),
    },
    hooks: {
      onSourceError: (key, source, message) => {
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "config_source_error",
            key,
            source,
            error: message,
          }),
        );
      },
    },
  });
}

/**
 * The operator consoles every switcher leaves out. Agents lives in Hub at
 * `/agents`, so its standalone entry only repeats it. Resolved per request.
 */
export async function hiddenConsoleIds(): Promise<readonly string[]> {
  return (await createResolver().value("agentsConsoleHidden"))
    ? ["agents"]
    : [];
}

/** Resolve per request so the dashboard can be disabled without a restart. */
export function ciDashboardEnabled(): Promise<boolean> {
  return createResolver().value("ciJobsEnabled");
}

export function hubGraphsEnabled(): Promise<boolean> {
  return createResolver().value("hubGraphsEnabled");
}

/** Resolve per request so the grouped Renovate queue can be turned off without a restart. */
export function renovateGroupingEnabled(): Promise<boolean> {
  return createResolver().value("renovateGroupingEnabled");
}

/** Resolve per request so Hub Agents wakeup reads can be disabled without a restart. */
export function agentOwnerWakeupEnabled(): Promise<boolean> {
  return createResolver().value("agentOwnerWakeupEnabled");
}

/** Resolve per Merge Train scheduling check so flag changes apply live without restart. */
export async function mergeTrainConfig(): Promise<MergeTrainConfig> {
  const resolver = createResolver();
  const [enabled, flakeRetryEnabled, ejectEnabled, settings] =
    await Promise.all([
      resolver.value("mergeTrainEnabled"),
      resolver.value("mergeTrainFlakeRetryEnabled"),
      resolver.value("mergeTrainEjectEnabled"),
      resolver.value("mergeTrainSettings"),
    ]);
  return {
    enabled,
    coalesceWindowSeconds: settings.coalesceWindowSeconds,
    maxBatchSize: settings.maxBatchSize,
    maxPrsPerTrain: settings.maxPrsPerTrain,
    speculativeOverlap: settings.speculativeOverlap,
    trainFirst: settings.trainFirst,
    maxParallelTrains: settings.maxParallelTrains,
    flakeRetryEnabled,
    ejectEnabled,
  };
}

/** Incident and digest mail routing is constructed at startup; changes require a restart. */
export async function alertEmailConfig() {
  const resolver = createResolver();
  const [
    enabled,
    dailyDigestQuietClear,
    incidentFrom,
    incidentTo,
    digestFrom,
    digestTo,
  ] = await Promise.all([
    resolver.value("alertEmailEnabled"),
    resolver.value("dailyDigestQuietClear"),
    resolver.value("incidentEmailFrom"),
    resolver.value("incidentEmailTo"),
    resolver.value("digestEmailFrom"),
    resolver.value("digestEmailTo"),
  ]);
  return {
    EMAIL_ENABLED: String(enabled),
    DAILY_DIGEST_QUIET_CLEAR: String(dailyDigestQuietClear),
    MAIL_FROM: incidentFrom,
    MAIL_TO: incidentTo,
    MAIL_DIGEST_FROM: digestFrom,
    MAIL_DIGEST_TO: digestTo,
  };
}

export type FlagMetricSink = {
  countEvaluation: (flag: string, reason: string, value: string) => void;
  countError: (operation: string) => void;
  providerReady: (ready: boolean) => void;
  snapshotAge: (seconds: number) => void;
  providerInfo: (info: { deployment: string } | undefined) => void;
};

export function flagMetricsRecorder(sink: FlagMetricSink): FlagMetricsRecorder {
  return createFlagMetricsRecorder({
    evaluations: {
      inc: ({ flag, reason, value }) => {
        sink.countEvaluation(flag, reason, value);
      },
    },
    errors: {
      inc: ({ operation }) => {
        sink.countError(operation);
      },
    },
    providerReady: {
      set: (value) => {
        sink.providerReady(value === 1);
      },
    },
    snapshotAge: {
      set: (value) => {
        sink.snapshotAge(value);
      },
    },
    providerInfo: {
      reset: () => {
        sink.providerInfo(undefined);
      },
      set: (labels) => {
        sink.providerInfo(labels);
      },
    },
  });
}

/**
 * Initialize the process-wide flag client (one per process).
 * `FEATURE_FLAGS_MODE`, `FLAGS_URL`, and `FLAGS_DEPLOYMENT` are bootstrap
 * variables read by the flags package.
 */
export async function initFeatureFlagClient(options: {
  environment: InitFeatureFlagsOptions["environment"];
  metrics: FlagMetricsRecorder;
}): Promise<{ shutdown: () => Promise<void> }> {
  await initFeatureFlags({
    ...(options.environment === undefined
      ? {}
      : { environment: options.environment }),
    metrics: options.metrics,
    onInitializationFailure: (message) => {
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "feature_flags_initialization_failed",
          error: message,
        }),
      );
    },
  });
  return { shutdown: () => shutdownFeatureFlags() };
}
