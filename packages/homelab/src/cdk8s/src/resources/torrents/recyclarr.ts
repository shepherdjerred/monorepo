import {
  ConfigMap,
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  Probe,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import {
  restrictedContainer,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import path from "node:path";

const CURRENT_DIRNAME = import.meta.dir;
const RECYCLARR_UID = 1000;

/**
 * Git owns the sync configuration. The init container reads the same Radarr
 * and Sonarr credentials as OpenTofu. Only the server needs its own API key.
 */
export async function createRecyclarrDeployment(chart: Chart) {
  const deployment = new Deployment(chart, "recyclarr", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    securityContext: { fsGroup: RECYCLARR_UID },
  });

  const localPathVolume = new ZfsNvmeVolume(chart, "recyclarr-pvc", {
    storage: Size.gibibytes(8),
  });

  const configPath = path.join(
    CURRENT_DIRNAME,
    "../../../config/recyclarr/recyclarr.yaml",
  );
  const configContent = await Bun.file(configPath).text();

  const configMap = new ConfigMap(chart, "recyclarr-config", {
    metadata: {
      name: "recyclarr-config",
    },
    data: {
      "recyclarr.yaml": configContent,
    },
  });

  const credentialVolumes = [
    {
      name: "radarr",
      itemId: "tvy75zdvgyajf57rvzywc7nqbu",
      field: "RADARR_API_KEY",
    },
    {
      name: "sonarr",
      itemId: "ou5byilomqmlx7askklqonyxfi",
      field: "SONARR_API_KEY",
    },
  ].map(({ name, itemId, field }) => {
    const item = onePasswordSecret(
      chart,
      "recyclarr-" + name + "-credential",
      itemId,
      { name: "recyclarr-" + name + "-credential" },
    );
    const secret = Secret.fromSecretName(
      chart,
      "recyclarr-" + name + "-secret",
      item.name,
    );
    return {
      name,
      volume: Volume.fromSecret(
        chart,
        "recyclarr-" + name + "-volume",
        secret,
        {
          items: { [field]: { path: "api-key" } },
        },
      ),
    };
  });

  const serverCredential = onePasswordSecret(
    chart,
    "recyclarr-api-credentials",
    "recyclarr-api-credentials",
    { name: "recyclarr-api-credentials" },
  );

  const configVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "recyclarr-volume",
    localPathVolume.claim,
  );

  const gitConfigVolume = Volume.fromConfigMap(
    chart,
    "recyclarr-git-config-volume",
    configMap,
  );

  const initScript = [
    "set -eu",
    "umask 077",
    // fsGroup makes this RWO volume writable. Git rejects clones owned by
    // v8's root user. Retain those caches and let v9 clone as its own UID.
    "for dir in /config/resources /config/repositories; do",
    '  if [ -d "$dir" ] && [ "$(stat -c %u "$dir")" = 0 ]; then',
    '    test ! -e "$dir.v8"',
    '    mv "$dir" "$dir.v8"',
    "  fi",
    "done",
    "RADARR_KEY=$(cat /credentials/radarr/api-key)",
    "SONARR_KEY=$(cat /credentials/sonarr/api-key)",
    'test -n "$RADARR_KEY" && test -n "$SONARR_KEY"',
    // Replace the root-owned files instead of writing through them.
    "stage=$(mktemp -d /config/.render.XXXXXX)",
    String.raw`printf "radarr_api_key: %s\nsonarr_api_key: %s\n" "$RADARR_KEY" "$SONARR_KEY" > "$stage/secrets.yml"`,
    'cat /git/recyclarr.yaml > "$stage/recyclarr.yaml"',
    'mv -f "$stage/secrets.yml" "$stage/recyclarr.yaml" /config/',
    'rmdir "$stage"',
  ].join("\n");

  deployment.addInitContainer({
    name: "render-config",
    image: `docker.io/library/busybox:${versions["library/busybox"]}`,
    command: ["/bin/sh", "-c", initScript],
    resources: {
      cpu: { request: Cpu.millis(10) },
      memory: { request: Size.mebibytes(16) },
    },
    securityContext: restrictedContainer(RECYCLARR_UID),
    volumeMounts: [
      { path: "/config", volume: configVolume },
      { path: "/git", volume: gitConfigVolume },
      ...credentialVolumes.map(({ name, volume }) => ({
        path: "/credentials/" + name,
        volume,
      })),
    ],
  });

  deployment.addContainer(
    withCommonProps({
      securityContext: restrictedContainer(RECYCLARR_UID),
      ports: [{ number: 7983, name: "management" }],
      readiness: Probe.fromHttpGet("/readyz", { port: 7983 }),
      resources: {
        cpu: { request: Cpu.millis(10) },
        memory: { request: Size.mebibytes(32) },
      },
      image: `ghcr.io/recyclarr/recyclarr:${versions.recyclarr}`,
      envVariables: {
        // v9's server defaults to midnight daily in the container time zone.
        RECYCLARR_API_KEY: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(
            chart,
            "recyclarr-api-key",
            serverCredential.name,
          ),
          key: "RECYCLARR_API_KEY",
        }),
      },
      volumeMounts: [
        {
          path: "/tmp",
          volume: Volume.fromEmptyDir(chart, "recyclarr-tmp", "recyclarr-tmp"),
        },
        {
          path: "/config",
          volume: configVolume,
        },
      ],
    }),
  );

  setRevisionHistoryLimit(deployment);

  // `recyclarr.yaml` points it at Sonarr (8989) and Radarr (7878) in this
  // namespace; it clones the TRaSH guides from GitHub over HTTPS.
  new KubeNetworkPolicy(chart, "recyclarr-egress-policy", {
    metadata: { name: "recyclarr-egress-policy" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      // v9 exposes an API and a management listener for local use only.
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        { to: [{ podSelector: {} }], ports: [tcp(8989), tcp(7878)] },
        externalHttpsEgressRule(),
      ],
    },
  });
}
