import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import {
  SERVICE_CATALOG,
  ServiceIndex,
} from "@shepherdjerred/ops-model/catalog.ts";
import { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import { OPS_MAILBOXES } from "@shepherdjerred/ops-model/email/mailbox.ts";

import { AlertService } from "#application/alert-service";
import { DigestService } from "#application/ops-digest-service";
import { OpsService } from "#application/ops-service";
import type { PreviewPort } from "#application/ports";
import { ReportService } from "#application/reports/report-service";
import { AlertmanagerClient } from "#infrastructure/alertmanager-client";
import { createTemporalAlertErrors } from "#infrastructure/temporal-alert-errors";
import { readConfig } from "#infrastructure/config";

type AppConfig = ReturnType<typeof readConfig>;
import {
  alertEmailConfig,
  ciDashboardEnabled,
  hiddenConsoleIds,
  hubGraphsEnabled,
  renovateGroupingEnabled,
  flagMetricsRecorder,
  initFeatureFlagClient,
} from "#infrastructure/digest-flag";
import { GrafanaPreviewClient } from "#infrastructure/grafana-preview-client";
import { HomeAssistantClient } from "#infrastructure/homeassistant-client";
import {
  initializeTracing,
  shutdownTracing,
} from "#infrastructure/observability";
import { MailClient, disabledMail } from "#infrastructure/mail-client";
import { createPrismaRepositories } from "#infrastructure/prisma-repositories";
import { PrometheusSeries } from "#infrastructure/prometheus-series";
import { createApp } from "#server/app";
import { ChangeBus } from "#server/change-bus";
import { Metrics } from "#server/metrics";
import { configuredHubOperator, createServerModules } from "#server/modules";
import { closeModules } from "#server/platform/module";
import { serializedWorker } from "#server/serialized-worker";
import { systemClock } from "#shared/time";

/** Mail client when every setting for the mailbox pair is present. */
function configuredMail(
  config: AppConfig,
  from: string | undefined,
  to: string | undefined,
): MailClient | null {
  const { MAIL_API_TOKEN, MAIL_API_URL } = config;
  if (
    MAIL_API_TOKEN === undefined ||
    MAIL_API_URL === undefined ||
    from === undefined ||
    to === undefined
  ) {
    return null;
  }
  return new MailClient({
    baseUrl: MAIL_API_URL,
    token: MAIL_API_TOKEN,
    from,
    to,
  });
}

function configuredHomeAssistant(
  config: AppConfig,
): HomeAssistantClient | null {
  const { HOMEASSISTANT_URL, HOMEASSISTANT_TOKEN } = config;
  if (HOMEASSISTANT_URL === undefined || HOMEASSISTANT_TOKEN === undefined) {
    return null;
  }
  return new HomeAssistantClient({
    baseUrl: HOMEASSISTANT_URL,
    token: HOMEASSISTANT_TOKEN,
  });
}

export function createHubOpsServices(input: {
  readonly config: AppConfig;
  readonly opsRepository: ReturnType<typeof createPrismaRepositories>["ops"];
  readonly reportRepository: ReturnType<
    typeof createPrismaRepositories
  >["reports"];
  readonly digestMailer: MailClient | null;
}) {
  const { config, opsRepository, reportRepository, digestMailer } = input;
  const series = new PrometheusSeries(config.PROMETHEUS_URL);
  const ops = new OpsService({
    repository: opsRepository,
    series,
    clock: systemClock,
    services: new ServiceIndex(SERVICE_CATALOG),
    grafanaUids: {
      prometheus: config.GRAFANA_PROMETHEUS_DATASOURCE_UID,
      loki: config.GRAFANA_LOKI_DATASOURCE_UID,
      tempo: config.GRAFANA_TEMPO_DATASOURCE_UID,
    },
  });
  const digests = new DigestService({
    repository: opsRepository,
    ops,
    series,
    mailer: digestMailer,
    clock: systemClock,
    dailyDigestQuietClear: config.DAILY_DIGEST_QUIET_CLEAR,
  });
  const reports = new ReportService({
    repository: reportRepository,
    digests,
    clock: systemClock,
    digestMailbox: {
      from: config.MAIL_DIGEST_FROM ?? OPS_MAILBOXES.digests.from,
      to: config.MAIL_DIGEST_TO ?? OPS_MAILBOXES.digests.to,
    },
    incidentMailbox: {
      from: config.MAIL_FROM ?? OPS_MAILBOXES.alerts.from,
      to: config.MAIL_TO ?? OPS_MAILBOXES.alerts.to,
    },
  });
  return { series, ops, digests, reports };
}

function createHubAlertService(
  config: AppConfig,
  repository: ReturnType<typeof createPrismaRepositories>["ledger"],
  metrics: Metrics,
) {
  const alertmanager = new AlertmanagerClient(config.ALERTMANAGER_URL);
  const grafanaPreviews = new GrafanaPreviewClient({
    baseUrl: config.GRAFANA_URL,
    token: config.GRAFANA_API_KEY,
    prometheusUid: config.GRAFANA_PROMETHEUS_DATASOURCE_UID,
    lokiUid: config.GRAFANA_LOKI_DATASOURCE_UID,
    tempoUid: config.GRAFANA_TEMPO_DATASOURCE_UID,
    allowedGeneratorHosts: config.PROMETHEUS_GENERATOR_HOSTS.split(",").map(
      (host) => host.trim(),
    ),
  });
  const previews: PreviewPort = {
    health: () => grafanaPreviews.health(),
    previews: async (input, alert) => {
      const result = await grafanaPreviews.previews(input, alert);
      for (const [source, preview] of Object.entries(result)) {
        if (preview.status === "error")
          metrics.increment("alert_dashboard_preview_failure_total", {
            source,
          });
      }
      return result;
    },
  };
  let mail = disabledMail;
  if (config.EMAIL_ENABLED) {
    const configured = configuredMail(config, config.MAIL_FROM, config.MAIL_TO);
    if (configured === null) {
      throw new Error("Mail configuration is incomplete");
    }
    mail = configured;
  }
  const service = new AlertService({
    repository,
    alertmanager,
    mail,
    homeAssistant: configuredHomeAssistant(config),
    previews,
    clock: systemClock,
    emailEnabled: config.EMAIL_ENABLED,
    ...(config.TEMPORAL_ERRORS_DSN === undefined
      ? {}
      : {
          reportTemporalAlerts: createTemporalAlertErrors(
            config.TEMPORAL_ERRORS_DSN,
          ),
        }),
  });
  return { service, grafanaPreviews };
}

function initHubFeatureFlags(metrics: Metrics) {
  return initFeatureFlagClient({
    environment: Bun.env,
    metrics: flagMetricsRecorder({
      countEvaluation: (flag, reason, value) => {
        metrics.increment("feature_flag_evaluations_total", {
          flag,
          reason,
          value,
        });
      },
      countError: (operation) => {
        metrics.increment("feature_flag_errors_total", { operation });
      },
      providerReady: (ready) => {
        metrics.gauge("feature_flag_provider_ready", ready ? 1 : 0);
      },
      snapshotAge: (seconds) => {
        metrics.gauge("feature_flag_snapshot_age_seconds", seconds);
      },
      providerInfo: (info) => {
        metrics.clearGauge("feature_flag_provider_info");
        if (info !== undefined)
          metrics.gauge("feature_flag_provider_info", 1, info);
      },
    }),
  });
}

export async function bootAlertDashboardServer() {
  const metrics = new Metrics();
  const featureFlags = await initHubFeatureFlags(metrics);
  const environment: Record<string, string | undefined> = Bun.env;
  const config = readConfig({ ...environment, ...(await alertEmailConfig()) });
  initializeTracing({
    enabled: config.TELEMETRY_ENABLED,
    serviceName: config.OTEL_SERVICE_NAME,
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
  });

  const {
    ledger: repository,
    ops: opsRepository,
    ci: ciRepository,
    reports: reportRepository,
  } = createPrismaRepositories(config.DATABASE_URL);
  const { service, grafanaPreviews } = createHubAlertService(
    config,
    repository,
    metrics,
  );
  const { series, ops, digests, reports } = createHubOpsServices({
    config,
    opsRepository,
    reportRepository,
    digestMailer: configuredMail(
      config,
      config.MAIL_DIGEST_FROM,
      config.MAIL_DIGEST_TO,
    ),
  });

  const changes = new ChangeBus();
  const runHomeAssistantWorker = serializedWorker(async () => {
    try {
      const processed = await service.drainHomeAssistantOutbox();
      if (processed > 0) {
        metrics.increment(
          "alert_dashboard_homeassistant_attempt_total",
          {},
          processed,
        );
      }
    } catch (error) {
      reportRepeatingFailure("homeassistant_worker_failed", error, {
        operation: "homeassistant-outbox",
      });
    }
  });

  const requestPeers = new WeakMap<Request, string>();
  const peerAddress = (request: Request) => requestPeers.get(request) ?? null;
  const verifyHubOperator = configuredHubOperator(config, peerAddress);
  const serverModules = createServerModules(
    config,
    peerAddress,
    verifyHubOperator,
    series,
  );
  const tempo =
    config.TEMPO_URL === undefined
      ? null
      : new TempoClient({ baseUrl: config.TEMPO_URL });
  const app = createApp({
    service,
    changes,
    metrics,
    webhookToken: config.ALERT_DASHBOARD_WEBHOOK_TOKEN,
    ops,
    digests,
    reports,
    opsIngestToken: config.OPS_INGEST_TOKEN,
    ...(config.SUPPORT_HUB_TOKEN === undefined
      ? {}
      : { supportToken: config.SUPPORT_HUB_TOKEN }),
    ciDashboard: {
      repository: ciRepository,
      enabled: ciDashboardEnabled,
      clock: systemClock,
    },
    hiddenConsoles: hiddenConsoleIds,
    hubGraphsEnabled,
    renovateGroupingEnabled,
    promotionStatusUrl: config.PROMOTION_STATUS_URL,
    ...(verifyHubOperator === undefined ? {} : { verifyHubOperator }),
    searchUpstreams: {
      trackerInternalUrl: config.TRACKER_INTERNAL_URL,
      errorsInternalUrl: config.ERRORS_INTERNAL_URL,
      errorsReadToken: config.ERRORS_READ_TOKEN,
      deliveryInternalUrl: config.DELIVERY_INTERNAL_URL,
      deliveryReadToken: config.DELIVERY_READ_TOKEN,
      agentsInternalUrl: config.AGENTS_INTERNAL_URL,
      agentsHubToken: config.AGENTS_HUB_TOKEN,
      experimentsInternalUrl: config.EXPERIMENTS_INTERNAL_URL,
      experimentsHubToken: config.EXPERIMENTS_HUB_TOKEN,
      mergeInternalToken: config.MERGE_WORKER_TOKEN ?? config.OPS_INGEST_TOKEN,
    },
    investigate: {
      series,
      loki: grafanaPreviews,
      tempo,
      grafanaUids: {
        prometheus: config.GRAFANA_PROMETHEUS_DATASOURCE_UID,
        loki: config.GRAFANA_LOKI_DATASOURCE_UID,
        tempo: config.GRAFANA_TEMPO_DATASOURCE_UID,
      },
    },
    onWebhookIngested: () => {
      void runHomeAssistantWorker();
    },
    modules: serverModules,
  });

  /** Longer than the wait and the report limit in the llm module together. */
  const LLM_IDLE_TIMEOUT_SECONDS = 130;
  const server = Bun.serve({
    hostname: config.HOST,
    port: config.PORT,
    idleTimeout: 30,
    fetch(request, bunServer) {
      const peer = bunServer.requestIP(request);
      if (peer !== null) requestPeers.set(request, peer.address);
      // An LLM report may wait its turn and then read a wide range in silence.
      if (new URL(request.url).pathname.startsWith("/api/llm/")) {
        bunServer.timeout(request, LLM_IDLE_TIMEOUT_SECONDS);
      }
      return app.fetch(request);
    },
  });
  console.warn(
    JSON.stringify({
      level: "info",
      message: "alert_dashboard_started",
      hostname: server.hostname,
      port: server.port,
    }),
  );

  return {
    server,
    service,
    changes,
    metrics,
    runHomeAssistantWorker,
    async stop() {
      await server.stop();
      await closeModules(serverModules);
      await service.disconnect();
      await featureFlags.shutdown();
      await shutdownTracing();
    },
  };
}
