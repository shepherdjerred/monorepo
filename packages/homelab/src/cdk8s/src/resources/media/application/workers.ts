import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { MAIL_API_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { ApiObject, type Chart, JsonPatch, Size } from "cdk8s";
import {
  Cpu,
  EnvValue,
  EnvFieldPaths,
  type IPersistentVolumeClaim,
  type ISecret,
  Volume,
} from "cdk8s-plus-31";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import { temporalErrorReportingEnvironment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/error-reporting.ts";
import { llmGatewayEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  MEDIA_APPLICATION_LABEL,
  MEDIA_PUBLIC_ORIGIN,
  mediaFeatureFlagEnvironment,
} from "./environment.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";

export type MediaApplicationClaims = {
  movies: IPersistentVolumeClaim;
  tv: IPersistentVolumeClaim;
  downloads: IPersistentVolumeClaim;
};

/**
 * Preserves the immutable Deployment `spec.selector.matchLabels` from when
 * these workers lived in `Chart("media")`, so `Chart("media-app")` adopts
 * them in place without recreation.
 */
const MEDIA_NETWORK_METADATA_ADDR = "media-media-network-c8f41f41";
const MEDIA_FILES_METADATA_ADDR = "media-media-files-c8cf6dd0";

export function createMediaActivityWorkers(
  chart: Chart,
  props: {
    database: SingleAppDatabase;
    bootstrap: ISecret;
    discord: ISecret;
    mail: ISecret;
    plex: { serviceName: string; tokenSecret: ISecret };
    qbittorrent: ISecret;
    /** Until Sonarr and Radarr are retired. */
    legacyApps: { sonarr: ISecret; radarr: ISecret };
    claims: MediaApplicationClaims;
  },
) {
  const shared = {
    ...props.database.env,
    ...mediaFeatureFlagEnvironment(),
    ...temporalAddressEnv(),
    TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
    ...temporalMetricsAddressEnv(),
    ENVIRONMENT: EnvValue.fromValue("production"),
    ...telemetryEnv(),
    ...temporalErrorReportingEnvironment(),
  };
  const network = createTemporalDomainWorker(chart, {
    name: "media-network",
    deploymentName: "media-media-network",
    metricsServiceName: "media-media-network-metrics-service",
    component: "media-network",
    featureFlagsEnabled: false,
    podLabels: { [MEDIA_APPLICATION_LABEL]: "true" },
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(1000),
    memoryRequest: Size.mebibytes(256),
    memoryLimit: Size.gibibytes(1),
    envVariables: {
      ...shared,
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("media-network"),
      TELEMETRY_SERVICE_NAME: EnvValue.fromValue("media-network"),
      MEDIA_CREDENTIAL_KEY: EnvValue.fromSecretValue({
        secret: props.bootstrap,
        key: "MEDIA_CREDENTIAL_KEY",
      }),
      DISCORD_BOT_TOKEN: EnvValue.fromSecretValue({
        secret: props.discord,
        key: "BOT_TOKEN",
      }),
      TMDB_API_KEY: EnvValue.fromSecretValue({
        secret: props.bootstrap,
        key: "TMDB_API_KEY",
      }),
      MAIL_API_TOKEN: EnvValue.fromSecretValue({
        secret: props.mail,
        key: "MAIL_API_TOKEN",
      }),
      MAIL_API_URL: EnvValue.fromValue(MAIL_API_ENDPOINT.url),
      PLEX_SERVER_URL: EnvValue.fromValue(
        `http://${props.plex.serviceName}.media.svc.cluster.local:32400`,
      ),
      PLEX_SERVER_TOKEN: EnvValue.fromSecretValue({
        secret: props.plex.tokenSecret,
        key: "password",
      }),
      PLEX_SERVER_MACHINE_ID: EnvValue.fromSecretValue({
        secret: props.bootstrap,
        key: "PLEX_SERVER_MACHINE_ID",
      }),
      QBITTORRENT_URL: EnvValue.fromValue(
        "http://media-qbittorrent-service.media.svc.cluster.local:8080",
      ),
      QBITTORRENT_USERNAME: EnvValue.fromValue("jerred"),
      QBITTORRENT_PASSWORD: EnvValue.fromSecretValue({
        secret: props.qbittorrent,
        key: "password",
      }),
      SONARR_URL: EnvValue.fromValue(
        "http://media-sonarr-service.media.svc.cluster.local:8989",
      ),
      SONARR_API_KEY: EnvValue.fromSecretValue({
        secret: props.legacyApps.sonarr,
        key: "SONARR_API_KEY",
      }),
      RADARR_URL: EnvValue.fromValue(
        "http://media-radarr-service.media.svc.cluster.local:7878",
      ),
      RADARR_API_KEY: EnvValue.fromSecretValue({
        secret: props.legacyApps.radarr,
        key: "RADARR_API_KEY",
      }),
      MAINTAINERR_URL: EnvValue.fromValue(
        "http://media-maintainerr-service.media.svc.cluster.local:6246",
      ),
      PUBLIC_ORIGIN: EnvValue.fromValue(MEDIA_PUBLIC_ORIGIN),
      QBITTORRENT_DOWNLOAD_ROOT: EnvValue.fromValue("/downloads"),
      ...llmGatewayEnvVars(props.bootstrap, "media-network"),
    },
  });
  const files = createTemporalDomainWorker(chart, {
    name: "media-files",
    deploymentName: "media-media-files",
    metricsServiceName: "media-media-files-metrics-service",
    component: "media-files",
    featureFlagsEnabled: false,
    podLabels: { [MEDIA_APPLICATION_LABEL]: "true" },
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(2000),
    memoryRequest: Size.mebibytes(512),
    memoryLimit: Size.gibibytes(2),
    envVariables: {
      ...shared,
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("media-files"),
      PLEX_SERVER_MACHINE_ID: EnvValue.fromSecretValue({
        secret: props.bootstrap,
        key: "PLEX_SERVER_MACHINE_ID",
      }),
      MEDIA_FILE_WORKER_POD_UID: EnvValue.fromFieldRef(EnvFieldPaths.POD_UID),
      TELEMETRY_SERVICE_NAME: EnvValue.fromValue("media-files"),
      MEDIA_MOVIES_DOWNLOAD_ROOT: EnvValue.fromValue("/downloads"),
      MEDIA_TV_DOWNLOAD_ROOT: EnvValue.fromValue("/downloads"),
      MEDIA_MOVIES_LIBRARY_ROOT: EnvValue.fromValue("/data/movies"),
      MEDIA_TV_LIBRARY_ROOT: EnvValue.fromValue("/data/tv"),
      MEDIA_MOVIES_CONTROL_ROOT: EnvValue.fromValue(
        "/data/movies/.media-control",
      ),
      MEDIA_TV_CONTROL_ROOT: EnvValue.fromValue("/data/tv/.media-control"),
    },
    volumeMounts: [
      {
        path: "/downloads",
        volume: Volume.fromPersistentVolumeClaim(
          chart,
          "media-files-downloads",
          props.claims.downloads,
        ),
        readOnly: true,
      },
      {
        path: "/data/movies",
        volume: Volume.fromPersistentVolumeClaim(
          chart,
          "media-files-movies",
          props.claims.movies,
        ),
      },
      {
        path: "/data/tv",
        volume: Volume.fromPersistentVolumeClaim(
          chart,
          "media-files-tv",
          props.claims.tv,
        ),
      },
    ],
  });
  ApiObject.of(network).addJsonPatch(
    JsonPatch.replace(
      "/spec/selector/matchLabels/cdk8s.io~1metadata.addr",
      MEDIA_NETWORK_METADATA_ADDR,
    ),
    JsonPatch.replace(
      "/spec/template/metadata/labels/cdk8s.io~1metadata.addr",
      MEDIA_NETWORK_METADATA_ADDR,
    ),
  );
  ApiObject.of(files).addJsonPatch(
    JsonPatch.replace(
      "/spec/selector/matchLabels/cdk8s.io~1metadata.addr",
      MEDIA_FILES_METADATA_ADDR,
    ),
    JsonPatch.replace(
      "/spec/template/metadata/labels/cdk8s.io~1metadata.addr",
      MEDIA_FILES_METADATA_ADDR,
    ),
  );
  return { network, files };
}
