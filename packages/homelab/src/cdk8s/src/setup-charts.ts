import { createGlitterBoysLauncherChart } from "./cdk8s-charts/glitter-boys-launcher.ts";
import type { App } from "cdk8s";
import { createAppsChart } from "./cdk8s-charts/apps.ts";
import { createScoutChart } from "./cdk8s-charts/scout.ts";
import { createStarlightKarmaBotChart } from "./cdk8s-charts/starlight-karma-bot.ts";
import { createRedlibChart } from "./cdk8s-charts/media/redlib.ts";
import { createCloudflareTunnelChart } from "./cdk8s-charts/platform/cloudflare-tunnel.ts";
import { createMediaChart } from "./cdk8s-charts/media/media.ts";
import { createMediaAppChart } from "./cdk8s-charts/media/media-app.ts";
import { createHomeChart } from "./cdk8s-charts/home.ts";
import { createSyncthingChart } from "./cdk8s-charts/media/syncthing.ts";
import { createGolinkChart } from "./cdk8s-charts/platform/golink.ts";
import { createArcadeChart } from "./cdk8s-charts/games/arcade.ts";
import { createGrafanaDbChart } from "./cdk8s-charts/platform/grafana-db.ts";
import { createS3StaticSitesChart } from "./cdk8s-charts/s3-static-sites.ts";
import { createWoodpeckerChart } from "./cdk8s-charts/platform/woodpecker.ts";
import { createTasknotesChart } from "./cdk8s-charts/tasknotes.ts";
import { createTemporalChart } from "./cdk8s-charts/platform/temporal.ts";
import { createTemporalWorkersChart } from "./cdk8s-charts/platform/temporal-workers.ts";
import { createBuildkitdChart } from "./cdk8s-charts/platform/buildkitd.ts";
import { createAlertDashboardChart } from "./cdk8s-charts/platform/alert-dashboard.ts";
import { createStashChart } from "./cdk8s-charts/media/stash.ts";
import { createStormBrainChart } from "./cdk8s-charts/storm-brain.ts";
import { createMcSandboxChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/mc-sandbox.ts";
import { createServiceProbesChart } from "./resources/monitoring/service-probes-chart.ts";
import { resetProbeRegistry } from "./misc/probes/probe-registry.ts";
import { applyApplicationReleasePolicy } from "./application-release-policy.ts";
import { createStormForumCharts } from "./resources/storm-forum/releases.ts";
import { firstPartyImageRecipe } from "./versions.ts";
import { createTrackerChart } from "./cdk8s-charts/platform/tracker.ts";
import { createDeliveryChart } from "./cdk8s-charts/platform/delivery.ts";
import { createDeliveryDataChart } from "./cdk8s-charts/platform/delivery-data.ts";
import { createTemporalDataChart } from "./cdk8s-charts/platform/temporal-data.ts";
import { createDeliveryControlPlaneChart } from "./cdk8s-charts/platform/delivery-control-plane.ts";
import { createClusterAdmissionChart } from "./cdk8s-charts/platform/cluster-admission.ts";
import { createClusterPlatformChart } from "./cdk8s-charts/platform/cluster-platform.ts";
import { createClusterObservabilityChart } from "./cdk8s-charts/platform/cluster-observability.ts";
import {
  deliveryActivation,
  deliveryExecutorActivation,
} from "./resources/delivery/activation.ts";
import { transitionRendering } from "./release-configuration.ts";
import { createCompanionCharts } from "./resources/companions/charts.ts";
import { applyOrdinaryDeliveryImageBindings } from "./ordinary-delivery-image-bindings.ts";
import {
  attachDockerHubPullSecrets,
  prepareDockerHubPullSecrets,
} from "./dockerhub-pull-secrets.ts";

import { createFlagsChart } from "./cdk8s-charts/flags.ts";

import { createStormStatsChart } from "./cdk8s-charts/storm-stats.ts";

import { createMailChart } from "./cdk8s-charts/mail.ts";
import { createFeedsChart } from "./cdk8s-charts/feeds.ts";
import { createErrorsChart } from "./cdk8s-charts/errors.ts";

import {
  createChartsBootstrapChart,
  createChartsChart,
} from "./cdk8s-charts/charts.ts";

import { createCiCacheChart } from "./cdk8s-charts/ci-cache.ts";

import { createArtifactsChart } from "./cdk8s-charts/artifacts.ts";
import { createExperimentsChart } from "./cdk8s-charts/experiments.ts";

import { createAnalyticsChart } from "./cdk8s-charts/analytics.ts";

import { createTestEngineChart } from "./cdk8s-charts/test-engine.ts";
import { createAgentsChart } from "./cdk8s-charts/agents.ts";

import { createStormAccountChart } from "./cdk8s-charts/storm-account.ts";

import { createLlmGatewayChart } from "./cdk8s-charts/llm-gateway.ts";
import { createBrowserChart } from "./cdk8s-charts/browser/index.ts";

import { createOrangeChart } from "./cdk8s-charts/orange/orange.ts";

import { createAntispamChart } from "./cdk8s-charts/antispam.ts";

import { createFinanceChart } from "./cdk8s-charts/finance/index.ts";

import { createMailboxChart } from "./cdk8s-charts/mailbox/index.ts";

import { createSupportChart } from "./cdk8s-charts/support/index.ts";

/**
 * Sets up all charts for the application
 */
export async function setupCharts(app: App): Promise<void> {
  // The probe registry is process-global module state (see probe-registry.ts)
  // — reset it so each independent setupCharts() run (the test suite calls
  // this many times per process, once per App instance) starts clean.
  resetProbeRegistry();

  await createAppsChart(app);
  // v2 cutover baseline: the same cluster objects the root renders above,
  // mirrored into per-concern charts (see resources/cluster-baseline/).
  createClusterAdmissionChart(app);
  createClusterPlatformChart(app);
  await createClusterObservabilityChart(app);
  const trackerImage = firstPartyImageRecipe("tracker");
  createTrackerChart(app, trackerImage);
  // Operator-run data layers precede the application charts that connect to
  // them; each owns its Namespace jointly with the application chart.
  createDeliveryDataChart(app);
  createTemporalDataChart(app);
  createDeliveryChart(app, deliveryActivation());
  createScoutChart(app, "beta");
  createScoutChart(app, "prod");
  createStarlightKarmaBotChart(app, "beta");
  createStarlightKarmaBotChart(app, "prod");

  // Per-service charts
  createRedlibChart(app);

  // S3-backed static sites
  createS3StaticSitesChart(app);
  createGlitterBoysLauncherChart(app);

  // New namespace charts
  createCloudflareTunnelChart(app);

  // Torvalds namespace charts (separate apps for easier future migration)
  // Prepare `media-app` before `media` so `chart:media` retains `dockerhub-pull-media`.
  createMediaAppChart(app, firstPartyImageRecipe("media"));
  await createMediaChart(app);
  await createHomeChart(app);
  createSyncthingChart(app);
  createGolinkChart(app, { image: firstPartyImageRecipe("golink") });
  createArcadeChart(app);
  createGrafanaDbChart(app);
  createWoodpeckerChart(app);
  createTasknotesChart(app);
  createAlertDashboardChart(app);
  createTemporalChart(app);
  createTemporalWorkersChart(app);
  createDeliveryControlPlaneChart(app, deliveryExecutorActivation());
  createBuildkitdChart(app);
  createStashChart(app);
  createStormBrainChart(app);
  createMcSandboxChart(app);
  createStormForumCharts(app);

  createFlagsChart(app);

  createStormStatsChart(app);

  createMailChart(app);
  createFeedsChart(app);
  createErrorsChart(app);

  createChartsChart(app);
  createChartsBootstrapChart(app);

  createCiCacheChart(app);

  createArtifactsChart(app);
  createExperimentsChart(app);

  createAnalyticsChart(app);

  createTestEngineChart(app);
  createAgentsChart(app);

  createStormAccountChart(app);

  createLlmGatewayChart(app);
  createBrowserChart(app);

  createOrangeChart(app);

  createAntispamChart(app);

  createFinanceChart(app);

  createMailboxChart(app);

  createSupportChart(app);

  // Must run last: reads the probe registry populated by every
  // TailscaleIngress/createIngress/createCloudflareTunnelBinding call above.
  createServiceProbesChart(app);
  // v2 cutover: companions of the upstream-chart Applications take over the
  // objects their constructors render into the root (see resources/companions/).
  if (transitionRendering()) createCompanionCharts(app);
  prepareDockerHubPullSecrets(app);
  applyOrdinaryDeliveryImageBindings(app);
  attachDockerHubPullSecrets(app);
  applyApplicationReleasePolicy(app);
}
