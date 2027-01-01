import {
  readArchiveObject,
  type ArchiveConfig,
} from "@shepherdjerred/llm-observability";
import { createOperatorVerifier } from "@shepherdjerred/experiments/operator-identity";
import { TempoClient } from "@shepherdjerred/ops-clients/tempo.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

import { reportRequestFailure } from "#server/platform/error-reports";
import type { SeriesPort } from "#application/ports";
import type { AlertDashboardConfig } from "#infrastructure/config";
import {
  agentOwnerWakeupEnabled,
  mergeTrainConfig,
} from "#infrastructure/digest-flag";
import type { ServerModule } from "#server/platform/module";
import {
  createAgentsOperatorCheck,
  createAgentsServerModule,
  resolveAgentsUpstreamConfig,
} from "../modules/agents/server.ts";
import {
  createBrowserOperatorCheck,
  createBrowserServerModule,
  resolveBrowserUpstreamConfig,
} from "../modules/browser/server.ts";
import {
  createExperimentsServerModule,
  type ExperimentsUpstream,
} from "../modules/experiments/server.ts";
import { createIncidentsServerModule } from "../modules/incidents/server.ts";
import { authorizesMainRepair } from "../modules/merge/recovery.ts";
import { createMergeServerModule } from "../modules/merge/server.ts";
import {
  createLlmGatewayOperatorCheck,
  createLlmGatewayServerModule,
  resolveLlmGatewayUpstreamConfig,
} from "../modules/llm/server.ts";
import { createSecurityServerModule } from "../modules/security/server.ts";
import { createTrackerServerModule } from "../modules/tracker/server.ts";

// The billing worker publishes today's UTC usage. Suppress yesterday's data
// at midnight and expire a stalled hourly report after two hours.
const OPENAI_COMPLIMENTARY_TOKENS = `
  sum(
    llm_billed_tokens{provider="openai",account="LLM gateway",service_tier="incentivized-tier",type=~"input|output"}
    and on(job, instance) topk(1,
      llm_billed_reconciliation_last_success_timestamp_seconds{provider="openai"}
      >= (time() - time() % 86400)
      >= (time() - 7200)
    )
  )
`;

function configuredExperiments(
  config: AlertDashboardConfig,
  verifyOperator: ExperimentsUpstream["verifyOperator"] | undefined,
): ExperimentsUpstream | undefined {
  const { EXPERIMENTS_INTERNAL_URL: origin, EXPERIMENTS_HUB_TOKEN: token } =
    config;
  return origin === undefined ||
    token === undefined ||
    verifyOperator === undefined
    ? undefined
    : { origin, token, verifyOperator };
}

export function configuredHubOperator(
  config: AlertDashboardConfig,
  peerAddress: (request: Request) => string | null,
): ExperimentsUpstream["verifyOperator"] | undefined {
  const {
    HUB_EXPERIMENTS_INGRESS_IDENTITY_DIR: identityDirectory,
    HUB_EXPERIMENTS_OPERATOR_LOGINS: logins,
    HUB_EXPERIMENTS_PUBLIC_ORIGIN: publicOrigin = APP_HOSTS.hub,
  } = config;
  if (identityDirectory === undefined || logins === undefined) {
    return undefined;
  }
  const verifyOperator = createOperatorVerifier({
    ingressNamespace: "alert-dashboard",
    ingressName: "alert-dashboard-alert-dashboard-hub-ingress-ingress",
    serviceName: "alert-dashboard-alert-dashboard-service",
    port: config.PORT,
    host: "hub",
    identityDirectory,
    operatorLogins: logins
      .split(",")
      .map((login) => login.trim())
      .filter(Boolean),
    publicOrigin,
  });
  return (request) => verifyOperator(request, peerAddress(request));
}

function configuredArchive(config: AlertDashboardConfig): ArchiveConfig | null {
  if (
    config.LLM_ARCHIVE_S3_BUCKET === undefined ||
    config.S3_ENDPOINT === undefined ||
    config.AWS_ACCESS_KEY_ID === undefined ||
    config.AWS_SECRET_ACCESS_KEY === undefined
  ) {
    return null;
  }
  return {
    bucket: config.LLM_ARCHIVE_S3_BUCKET,
    prefix: config.LLM_ARCHIVE_S3_PREFIX,
    region: "us-east-1",
    endpoint: config.S3_ENDPOINT,
    accessKeyId: config.AWS_ACCESS_KEY_ID,
    secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
    forcePathStyle: true,
  };
}

/**
 * The server composition root: every module mounted beside the built-in Ops
 * and alert-ledger routes. The client counterpart is `src/client/modules.ts`.
 */
export function createServerModules(
  config: AlertDashboardConfig,
  peerAddress: (request: Request) => string | null,
  verifyOperator: ExperimentsUpstream["verifyOperator"] | undefined,
  series: Pick<SeriesPort, "scalar">,
): readonly ServerModule[] {
  const tempo =
    config.TEMPO_URL === undefined
      ? null
      : new TempoClient({ baseUrl: config.TEMPO_URL });
  const archive = configuredArchive(config);
  const experiments = configuredExperiments(config, verifyOperator);
  const agentsUpstream = resolveAgentsUpstreamConfig(config);
  const browserUpstream = resolveBrowserUpstreamConfig(config);
  const llmGatewayUpstream = resolveLlmGatewayUpstreamConfig(config);
  const incidents = createIncidentsServerModule({
    databaseUrl: config.INCIDENTS_DATABASE_URL,
    webhookToken: config.ALERT_DASHBOARD_WEBHOOK_TOKEN,
    opsIngestToken: config.OPS_INGEST_TOKEN,
    publicOrigin: APP_HOSTS.hub,
  });
  return [
    incidents,
    ...(config.MERGE_DATABASE_URL === undefined ||
    config.MERGE_WORKER_TOKEN === undefined
      ? []
      : [
          createMergeServerModule({
            databaseUrl: config.MERGE_DATABASE_URL,
            workerToken: config.MERGE_WORKER_TOKEN,
            opsIngestToken: config.OPS_INGEST_TOKEN,
            producerTokens: config.mergeProducerTokens,
            trainConfig: mergeTrainConfig,
            verifyOperator,
            mainCiRed: async () => {
              const open = await incidents.service.check({ system: "main-ci" });
              return open.incidents.length > 0;
            },
            activeIncident: async (id, pr) => {
              const open = await incidents.service.check({ system: "main-ci" });
              if (
                !open.incidents.some(
                  ({ incident }) => incident.identifier === id,
                )
              )
                return false;
              return authorizesMainRepair(
                await incidents.service.byRef(id),
                pr,
              );
            },
          }),
        ]),
    createSecurityServerModule({
      verifyOperator,
      databaseUrl: config.SECURITY_DATABASE_URL,
    }),
    ...(experiments === undefined
      ? []
      : [createExperimentsServerModule(experiments)]),
    createTrackerServerModule(
      verifyOperator !== undefined && config.TRACKER_INTERNAL_URL !== undefined
        ? {
            origin: config.TRACKER_INTERNAL_URL,
            verifyOperator,
          }
        : undefined,
    ),
    createAgentsServerModule(
      agentsUpstream === null
        ? null
        : {
            origin: agentsUpstream.origin,
            token: agentsUpstream.token,
            authorize: createAgentsOperatorCheck({
              identityDirectory: agentsUpstream.identityDirectory,
              operatorLogins: agentsUpstream.operatorLogins,
              peerAddress,
            }),
          },
      { ownerWakeupEnabled: agentOwnerWakeupEnabled },
    ),
    createBrowserServerModule(
      browserUpstream === null
        ? null
        : {
            origin: browserUpstream.origin,
            token: browserUpstream.token,
            authorize: createBrowserOperatorCheck({
              identityDirectory: browserUpstream.identityDirectory,
              operatorLogins: browserUpstream.operatorLogins,
              peerAddress,
            }),
          },
    ),
    createLlmGatewayServerModule(
      llmGatewayUpstream === null
        ? null
        : {
            origin: llmGatewayUpstream.origin,
            token: llmGatewayUpstream.token,
            authorize: createLlmGatewayOperatorCheck({
              identityDirectory: llmGatewayUpstream.identityDirectory,
              operatorLogins: llmGatewayUpstream.operatorLogins,
              peerAddress,
            }),
            archive,
            archiveReader: readArchiveObject,
            tempo,
            openAiComplimentaryTokens: () =>
              series.scalar(OPENAI_COMPLIMENTARY_TOKENS),
            reportOpenAiComplimentaryFailure: (context, error) => {
              reportRequestFailure(context, error, {
                module: "llm",
                upstream: "prometheus",
              });
            },
          },
    ),
  ];
}
