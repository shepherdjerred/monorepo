import {
  ConfigMap,
  Cpu,
  Deployment,
  DeploymentStrategy,
  Protocol,
  SeccompProfileType,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { ApiObject, JsonPatch, Size } from "cdk8s";
import {
  ROOT_GID,
  ROOT_UID,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  createHaCustomComponentInitContainer,
  createPruneStaleComponentsInitContainer,
  HA_CUSTOM_COMPONENTS,
} from "@shepherdjerred/homelab/cdk8s/src/resources/home/ha-custom-components.ts";
import { httpProbes } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/kubelet-probes.ts";
import { Glob } from "bun";

export async function createHomeAssistantDeployment(chart: Chart) {
  const deployment = new Deployment(chart, "homeassistant", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/host-network":
          "Required for mDNS and local network device discovery",
        "ignore-check.kube-linter.io/run-as-non-root":
          "Home Assistant requires root for hardware access",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Home Assistant requires writable filesystem for runtime data",
      },
    },
  });

  const claim = new ZfsNvmeVolume(chart, "homeassistant-pvc", {
    storage: Size.gibibytes(96),
  });

  const volume = Volume.fromPersistentVolumeClaim(
    chart,
    "homeassistant-volume",
    claim.claim,
  );

  const configDirectory = `${import.meta.dir}/../../../config/homeassistant`;
  const glob = new Glob("*");
  const scannedFiles: string[] = [];
  for await (const entry of glob.scan({
    cwd: configDirectory,
    onlyFiles: true,
  })) {
    const name = entry.split("/").pop() ?? entry;
    if (name) {
      scannedFiles.push(name);
    }
  }
  // Glob scan order follows the filesystem, which differs between checkouts.
  // The subPath volumeMounts below are an ordered list, so an unsorted scan
  // changes the pod template on every render and rolls Home Assistant.
  const files = scannedFiles.toSorted();

  const config = new ConfigMap(chart, "ha-cm");
  config.addDirectory(configDirectory);
  const configVolume = Volume.fromConfigMap(chart, "ha-cm-volume", config);

  // Pod-template annotation so a config change triggers a rollout. The config
  // files are mounted via subPath (below), which K8s never hot-reloads, and the
  // cluster runs no config-reloader controller — so without this the pod serves
  // stale config until a manual `kubectl rollout restart`. Deterministic over the
  // sorted file contents, so an unchanged config yields the same hash (no spurious
  // rollout or ArgoCD drift).
  const configHasher = new Bun.CryptoHasher("sha256");
  for (const file of files) {
    configHasher.update(file);
    configHasher.update(await Bun.file(`${configDirectory}/${file}`).text());
  }
  deployment.podMetadata.addAnnotation(
    "config-hash",
    configHasher.digest("hex").slice(0, 12),
  );

  // Every HA custom_components/www-community entry on this PVC is pinned in
  // git (see ha-custom-components.ts) — nothing installs or updates through
  // HACS anymore. The prune container removes HACS itself and anything not
  // in HA_CUSTOM_COMPONENTS, so undeclared state can't silently persist.
  for (const spec of HA_CUSTOM_COMPONENTS) {
    deployment.addInitContainer({
      ...(await createHaCustomComponentInitContainer(spec)),
      volumeMounts: [{ path: "/config", volume }],
    });
  }
  deployment.addInitContainer({
    ...createPruneStaleComponentsInitContainer(HA_CUSTOM_COMPONENTS),
    volumeMounts: [{ path: "/config", volume }],
  });

  deployment.addContainer(
    withCommonProps({
      securityContext: {
        ensureNonRoot: false,
        user: ROOT_UID,
        group: ROOT_GID,
        // HA runs as root with a writable rootfs, but is NOT privileged: it
        // mounts no host devices (no GPU/USB/serial passthrough). Dropping
        // privileged removes blanket host /dev access. Verified live: pod
        // boots, HTTP 200, no device/permission errors.
        readOnlyRootFilesystem: false,
        privileged: false,
        allowPrivilegeEscalation: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      image: `ghcr.io/home-assistant/home-assistant:${versions["home-assistant/home-assistant"]}`,
      ports: [
        {
          name: "port-8123-web",
          number: 8123,
          protocol: Protocol.TCP,
        },
      ],
      // The pod uses the host network, so the kubelet probes 8123 on the node
      // address, where Home Assistant listens too. `/manifest.json` is served
      // without authentication. Bootstrap can wait several minutes on slow
      // integrations, so startup allows twenty.
      ...httpProbes(8123, {
        live: "/manifest.json",
        ready: "/manifest.json",
        startup: { failureThreshold: 120, periodSeconds: 10 },
      }),
      volumeMounts: [
        {
          path: "/config",
          volume,
        },
        ...files.map((file) => {
          return {
            path: `/config/${file}`,
            subPath: file,
            volume: configVolume,
          };
        }),
      ],
      resources: {
        cpu: {
          request: Cpu.millis(100),
          limit: Cpu.millis(2000),
        },
        // 30d working-set peak is ~1.1Gi; request reflects steady state.
        memory: {
          request: Size.gibibytes(1),
          limit: Size.gibibytes(2),
        },
      },
    }),
  );

  setRevisionHistoryLimit(deployment);

  // this simplifies mDNS
  // TODO: remove host networking -- might not be possible with Talos
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/hostNetwork", true),
  );

  const service = new Service(chart, "homeassistant-service", {
    selector: deployment,
    ports: [{ port: 8123 }],
  });

  new TailscaleIngress(chart, "homeassistant-tailscale-ingress", {
    service,
    host: tailnetService("homeassistant"),
  });

  createCloudflareTunnelBinding(chart, "homeassistant-cf-tunnel", {
    serviceName: service.name,
    port: 8123,
  });
}
