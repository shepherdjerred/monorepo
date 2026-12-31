import type { Chart } from "cdk8s";
import { EnvValue, Secret, Volume, type VolumeMount } from "cdk8s-plus-31";
import { dockerHubPullSecretName } from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";

export type MaintenanceSecretMounts = {
  readonly envVariables: Readonly<Record<string, EnvValue>>;
  readonly volumeMounts: readonly VolumeMount[];
};

export function createMaintenanceSecretMounts(
  chart: Chart,
  namespace: string,
  s3: { readonly endpoint: string; readonly region: string },
): MaintenanceSecretMounts {
  const turboCacheSecret = Secret.fromSecretName(
    chart,
    "temporal-maintenance-turbo-cache-secret",
    "ci-turbo-cache-credentials",
  );
  const dockerHubPullSecret = Secret.fromSecretName(
    chart,
    "temporal-maintenance-dockerhub-pull-secret",
    dockerHubPullSecretName(namespace),
  );
  const seaweedfsHandoffSecret = Secret.fromSecretName(
    chart,
    "temporal-maintenance-seaweedfs-secret",
    "ci-seaweedfs-credentials",
  );
  const turboCacheTokenVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-turbo-cache-token-volume",
    turboCacheSecret,
    { items: { TURBO_TOKEN: { path: "token" } } },
  );
  const trivyDockerConfigVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-trivy-docker-config-volume",
    dockerHubPullSecret,
    { items: { ".dockerconfigjson": { path: "config.json" } } },
  );
  const seaweedfsHandoffVolume = Volume.fromSecret(
    chart,
    "temporal-maintenance-seaweedfs-volume",
    seaweedfsHandoffSecret,
    {
      items: {
        SEAWEEDFS_HANDOFF_ACCESS_KEY_ID: { path: "access-key-id" },
        SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY: { path: "secret-access-key" },
      },
    },
  );
  return {
    envVariables: {
      TURBO_CACHE_TOKEN_FILE: EnvValue.fromValue(
        "/run/secrets/turbo-cache/token",
      ),
      DOCKER_CONFIG: EnvValue.fromValue("/etc/trivy-docker"),
      S3_ENDPOINT: EnvValue.fromValue(s3.endpoint),
      S3_REGION: EnvValue.fromValue(s3.region),
      S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
      AWS_ACCESS_KEY_ID_FILE: EnvValue.fromValue(
        "/run/secrets/seaweedfs/access-key-id",
      ),
      AWS_SECRET_ACCESS_KEY_FILE: EnvValue.fromValue(
        "/run/secrets/seaweedfs/secret-access-key",
      ),
    },
    volumeMounts: [
      {
        path: "/run/secrets/turbo-cache",
        volume: turboCacheTokenVolume,
        readOnly: true,
      },
      {
        path: "/etc/trivy-docker",
        volume: trivyDockerConfigVolume,
        readOnly: true,
      },
      {
        path: "/run/secrets/seaweedfs",
        volume: seaweedfsHandoffVolume,
        readOnly: true,
      },
    ],
  };
}
