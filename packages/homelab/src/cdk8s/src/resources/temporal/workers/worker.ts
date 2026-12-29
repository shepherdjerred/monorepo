import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { Size, type Chart } from "cdk8s";
import { ZfsSataVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-sata-volume.ts";
import { EnvValue, Secret, Volume } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { CI_TEST_ENGINE_INGEST_ITEM } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/ci-credential-items.ts";
import {
  createTemporalWorkerAuditRbac,
  createTemporalWorkerTasknotesCanaryRbac,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/audit-rbac.ts";
import { createTemporalWorkerCrdReaderRbac } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/crd-rbac.ts";
import { createTemporalWorkerCiWorkspaceReaperRbac } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/ci-workspace-reaper-rbac.ts";
import { createTemporalWorkerCiWorkspaceGoldenRbac } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/ci-workspace-golden-rbac.ts";
import {
  glitterContextEnv,
  discordArchiveEnv,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/discord-archive-env.ts";
import { createTemporalGlitterWorkers } from "./glitter-worker.ts";
import { createTemporalIngressWorkers } from "./ingress-workers.ts";
import { homelabAuditEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/homelab-audit-env.ts";
import {
  createTemporalOperationsWorkers,
  githubEnv,
} from "./operations-workers.ts";
import {
  TEMPORAL_WORKER_VAULT_ITEM_ID,
  temporalWorkerGatewayEnv,
} from "./openai-workload-env.ts";
import { createTemporalWorkflowWorkers } from "./workflow-worker.ts";
import {
  createTemporalWorkerMaintenanceRbac,
  createTemporalStormRbac,
  createTemporalWorkerServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/worker-rbac.ts";
import { temporalFeatureFlagEnvironment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/feature-flags.ts";
import { createTemporalPromotionWorker } from "./promotion-worker.ts";
import { createTemporalRenovateProposalWorker } from "./renovate-proposal-worker.ts";
import { createTemporalMonarchWorker } from "./monarch-worker.ts";
import {
  createBillingWorkerSecrets,
  createOperationsSecretVolumes,
  createRepoWorkerServiceSecrets,
  createWebInsightsWorkerSecrets,
} from "./worker-secrets.ts";
import {
  telemetryEnv,
  bugsinkEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

export type CreateTemporalWorkerDeploymentProps = {
  serverServiceName: string;
};

export function createTemporalWorkerDeployment(
  chart: Chart,
  props: CreateTemporalWorkerDeploymentProps,
) {
  const onePasswordItem = onePasswordSecret(
    chart,
    "temporal-worker-1p",
    TEMPORAL_WORKER_VAULT_ITEM_ID,
    { name: "temporal-temporal-worker-1p" },
  );
  const secret = Secret.fromSecretName(
    chart,
    "temporal-worker-secret",
    onePasswordItem.name,
  );
  const workerProps = {
    serverServiceName: props.serverServiceName,
    temporalSecret: secret,
  };
  const promotionDeployment = createTemporalPromotionWorker(chart, workerProps);
  createTemporalRenovateProposalWorker(chart, workerProps);
  const monarchDeployment = createTemporalMonarchWorker(chart, workerProps);
  const flagsAuthItem = onePasswordSecret(
    chart,
    "temporal-flags-auth-1p",
    "dzcroze2qcoibfz3illceozbea",
    { name: "flags-auth" },
  );
  const flagsAuthSecret = Secret.fromSecretName(
    chart,
    "temporal-flags-auth-secret",
    flagsAuthItem.name,
  );
  const { feedsAuthSecret, orangeAuthSecret } =
    createRepoWorkerServiceSecrets(chart);
  const analyticsAuthItem = onePasswordSecret(
    chart,
    "temporal-analytics-internal-auth-1p",
    "analytics-internal-auth",
    { name: "analytics-internal-auth" },
  );
  const analyticsAuthSecret = Secret.fromSecretName(
    chart,
    "temporal-analytics-internal-auth-secret",
    analyticsAuthItem.name,
  );
  const webInsightsSecrets = createWebInsightsWorkerSecrets(chart);
  const appleAscItem = onePasswordSecret(
    chart,
    "temporal-apple-asc-1p",
    "a5cmba3v6x5bl4vozj3jvmk4he",
    { name: "temporal-apple-asc" },
  );
  const appleAscSecret = Secret.fromSecretName(
    chart,
    "temporal-apple-asc-secret",
    appleAscItem.name,
  );
  const stormDiscordItem = onePasswordSecret(
    chart,
    "temporal-storm-discord-1p",
    "yqp25gif2grm5gkg6l44e6vmxy",
    { name: "storm-discord-bot" },
  );
  const stormDiscordSecret = Secret.fromSecretName(
    chart,
    "temporal-storm-discord-secret",
    stormDiscordItem.name,
  );
  const ciGithubItem = onePasswordSecret(
    chart,
    "temporal-ci-github-credentials-1p",
    "34gzcrhwdm34lpadyly3rcsu44",
    { name: "temporal-ci-github-credentials" },
  );
  const ciGithubSecret = Secret.fromSecretName(
    chart,
    "temporal-ci-github-credentials-secret",
    ciGithubItem.name,
  );
  // The read-only `homelab-audit` ArgoCD account's token, minted by
  // the argocd OpenTofu stack (homelab-cdktn/src/stacks/argocd.ts). The
  // construct id keeps the generated item and Secret names stable.
  const argocdItem = onePasswordSecret(
    chart,
    "temporal-argocd-admin-1p",
    "argocd-homelab-audit-token",
    { name: "temporal-temporal-argocd-admin-1p" },
  );
  const argocdSecret = Secret.fromSecretName(
    chart,
    "temporal-argocd-admin-secret",
    argocdItem.name,
  );
  const starlightBotItem = onePasswordSecret(
    chart,
    "temporal-starlight-bot-1p",
    "cmp6si6n5syhr4smxew3qfcmfi",
    { name: "temporal-temporal-starlight-bot-1p" },
  );
  const starlightBotSecret = Secret.fromSecretName(
    chart,
    "temporal-starlight-bot-secret",
    starlightBotItem.name,
  );
  const {
    openAiUsageMonitorSecret,
    billingAntiCaptchaSecret,
    billingAirVpnSecret,
  } = createBillingWorkerSecrets(chart);

  const infraServiceAccount = createTemporalWorkerServiceAccount(chart, {
    constructId: "temporal-infra-worker-sa",
    name: "temporal-infra-worker",
  });

  createTemporalWorkerMaintenanceRbac(chart, [infraServiceAccount]);
  createTemporalStormRbac(chart, infraServiceAccount);

  // Cluster-wide read-only RBAC for deterministic collectors.
  createTemporalWorkerAuditRbac(chart, [infraServiceAccount]);
  createTemporalWorkerTasknotesCanaryRbac(chart, [infraServiceAccount]);

  // Read-only CRD access for homelab-crd-imports-daily. See ./crd-rbac.ts.
  createTemporalWorkerCrdReaderRbac(chart, [infraServiceAccount]);

  // Deletes leaked Woodpecker step pods and workspace claims in woodpecker-ci.
  createTemporalWorkerCiWorkspaceReaperRbac(chart, [infraServiceAccount]);

  // Snapshots the golden CI workspace and selects it for new workspaces.
  createTemporalWorkerCiWorkspaceGoldenRbac(chart, [infraServiceAccount]);

  const { ddnsApiTokenVolume, gitBackupTokenVolume } =
    createOperationsSecretVolumes(chart);
  const gitMirrorCachePvc = new ZfsSataVolume(
    chart,
    "temporal-git-mirror-cache",
    { storage: Size.gibibytes(128) },
  );
  // Apply alongside Deployment/temporal-temporal-repo-worker (wave 3): zfs-hdd
  // uses WaitForFirstConsumer, so a wave-0 claim stays Progressing until its
  // first pod mounts it.
  gitMirrorCachePvc.claim.metadata.addAnnotation(
    "argocd.argoproj.io/sync-wave",
    "3",
  );
  const gitMirrorCacheVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "temporal-git-mirror-cache-volume",
    gitMirrorCachePvc.claim,
  );

  const { gatewayDeployment, homeDeployment, reportsDeployment } =
    createTemporalIngressWorkers(chart, {
      serverServiceName: props.serverServiceName,
      secret,
    });

  const workflowDeployments = createTemporalWorkflowWorkers(chart, {
    serverServiceName: props.serverServiceName,
  });

  const glitterCommonEnv = {
    ...temporalFeatureFlagEnvironment(),
    ...temporalAddressEnv(props.serverServiceName),
    TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
    ...temporalMetricsAddressEnv(),
    ENVIRONMENT: EnvValue.fromValue("production"),
    ...telemetryEnv(),
    ...bugsinkEnv(secret),
  };
  const { archiveDeployment, contextDeployment } = createTemporalGlitterWorkers(
    chart,
    {
      archiveEnvVariables: {
        ...glitterCommonEnv,
        TEMPORAL_WORKER_ROLE: EnvValue.fromValue("discord-archive"),
        TELEMETRY_SERVICE_NAME: EnvValue.fromValue(
          "temporal-discord-archive-worker",
        ),
        ...discordArchiveEnv(
          secret,
          starlightBotSecret,
          stormDiscordSecret,
          analyticsAuthSecret,
        ),
      },
      contextEnvVariables: {
        ...glitterCommonEnv,
        TEMPORAL_WORKER_ROLE: EnvValue.fromValue("glitter-context"),
        TELEMETRY_SERVICE_NAME: EnvValue.fromValue(
          "temporal-glitter-context-worker",
        ),
        ...temporalWorkerGatewayEnv(chart, secret, {
          caller: "temporal-glitter-context-worker",
          workloads: ["glitter-context"],
        }),
        ...githubEnv(secret),
        ...glitterContextEnv(secret),
      },
    },
  );

  // Project talosconfig YAML from 1Password for homelab-audit-daily (fail-fast if missing).
  const talosConfigVolume = Volume.fromSecret(
    chart,
    "temporal-worker-talosconfig",
    secret,
    {
      name: "talosconfig",
      items: { TALOSCONFIG_YAML: { path: "config" } },
      defaultMode: 0o400,
    },
  );
  const testEngineIngestItem = onePasswordSecret(
    chart,
    "temporal-test-engine-ingest-1p",
    CI_TEST_ENGINE_INGEST_ITEM,
    { name: "temporal-test-engine-ingest" },
  );
  const testEngineIngestSecret = Secret.fromSecretName(
    chart,
    "temporal-test-engine-ingest-secret",
    testEngineIngestItem.name,
  );
  const {
    infraDeployment,
    repoDeployment,
    scoutDeployment,
    billingDeployment,
  } = createTemporalOperationsWorkers(chart, {
    serverServiceName: props.serverServiceName,
    secret,
    flagsAuthSecret,
    feedsAuthSecret,
    orangeAuthSecret,
    analyticsAuthSecret,
    ...webInsightsSecrets,
    appleAscSecret,
    stormDiscordSecret,
    ciGithubSecret,
    testEngineIngestSecret,
    infraServiceAccount,
    homelabAuditEnvironment: homelabAuditEnv(secret, argocdSecret),
    talosConfigVolume,
    ddnsApiTokenVolume,
    gitBackupTokenVolume,
    gitMirrorCacheVolume,
    billingSecret: openAiUsageMonitorSecret,
    billingAntiCaptchaSecret,
    billingAirVpnSecret,
  });

  return {
    promotionDeployment,
    gatewayDeployment,
    homeDeployment,
    reportsDeployment,
    workflowCandidateDeployment: workflowDeployments.candidate,
    infraDeployment,
    repoDeployment,
    scoutDeployment,
    billingDeployment,
    monarchDeployment,
    discordArchiveDeployment: archiveDeployment,
    glitterContextDeployment: contextDeployment,
  };
}
