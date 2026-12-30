import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  DaemonSet,
  Probe,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ciNodeTaintedNode } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";

const CURRENT_DIRNAME = path.dirname(fileURLToPath(import.meta.url));

type HostMountSpec = {
  readonly id: string;
  readonly hostPath: string;
  readonly mountPath: string;
  readonly readOnly?: boolean;
};

export type HostTextfileCollectorOptions = {
  readonly serviceAccountName: string;
  readonly configMapName: string;
  readonly collectorName: string;
  readonly scriptKey: string;
  readonly scriptRelativePath: string;
  readonly annotations: Record<string, string>;
  readonly podLabels?: Record<string, string>;
  readonly image: string;
  readonly shellScript: string;
  readonly promFile: string;
  readonly livenessInitialDelaySeconds: number;
  readonly livenessPeriodSeconds: number;
  readonly scriptVolumeId: string;
  readonly hostMounts: readonly HostMountSpec[];
  readonly textfileCollectorVolumeId: string;
};

export async function createHostTextfileCollector(
  chart: Chart,
  options: HostTextfileCollectorOptions,
) {
  const scriptPath = path.join(CURRENT_DIRNAME, options.scriptRelativePath);
  const scriptContent = await Bun.file(scriptPath).text();

  const serviceAccount = new ServiceAccount(chart, options.serviceAccountName, {
    metadata: {
      name: options.serviceAccountName,
      namespace: "prometheus",
    },
  });

  const scriptConfigMap = new ConfigMap(chart, options.configMapName, {
    metadata: {
      name: options.configMapName,
      namespace: "prometheus",
    },
    data: {
      [options.scriptKey]: scriptContent,
    },
  });

  const daemonSet = new DaemonSet(chart, options.collectorName, {
    metadata: {
      name: options.collectorName,
      namespace: "prometheus",
      labels: {
        app: options.collectorName,
      },
      annotations: options.annotations,
    },
    serviceAccount,
    ...(options.podLabels === undefined
      ? {}
      : { podMetadata: { labels: options.podLabels } }),
    securityContext: {
      ensureNonRoot: false,
      fsGroup: 0,
    },
  });

  // The container copies its script once at start, so a script change must
  // replace the pods.
  daemonSet.podMetadata.addAnnotation(
    "checksum/script",
    new Bun.CryptoHasher("sha256").update(scriptContent).digest("hex"),
  );

  daemonSet.scheduling.tolerate(ciNodeTaintedNode());

  const container = daemonSet.addContainer({
    name: options.collectorName,
    image: options.image,
    command: ["/bin/sh"],
    args: ["-c", options.shellScript],
    liveness: Probe.fromCommand(
      [
        "sh",
        "-c",
        `! grep -q 'collection failed' /host/var/lib/node_exporter/textfile_collector/${options.promFile}`,
      ],
      {
        initialDelaySeconds: Duration.seconds(
          options.livenessInitialDelaySeconds,
        ),
        periodSeconds: Duration.seconds(options.livenessPeriodSeconds),
        failureThreshold: 3,
      },
    ),
    securityContext: {
      privileged: true,
      allowPrivilegeEscalation: true,
      ensureNonRoot: false,
      readOnlyRootFilesystem: true,
      user: 0,
      group: 0,
    },
    // Without this, cdk8s-plus defaults to a 1 CPU / 512Mi request — 30d peak is <20m / <50Mi.
    // The scripts run short multi-process bursts every 5-15 minutes: even a
    // 1000m CPU limit left smartctl-collector 70% CFS-throttled while average
    // CPU stayed tiny. Keep the 50m request and 256Mi memory ceiling without an
    // artificial CPU limit, matching prometheus-node-exporter.
    resources: {
      cpu: {
        request: Cpu.millis(50),
      },
      memory: {
        request: Size.mebibytes(64),
        limit: Size.mebibytes(256),
      },
    },
  });

  const scriptVolume = Volume.fromConfigMap(
    chart,
    options.scriptVolumeId,
    scriptConfigMap,
  );
  daemonSet.addVolume(scriptVolume);
  container.mount("/scripts", scriptVolume);

  const tmpVolume = Volume.fromEmptyDir(
    chart,
    `${options.collectorName}-tmp`,
    `${options.collectorName}-tmp`,
  );
  daemonSet.addVolume(tmpVolume);
  container.mount("/tmp", tmpVolume);

  for (const mount of options.hostMounts) {
    const volume = Volume.fromHostPath(chart, mount.id, mount.id, {
      path: mount.hostPath,
    });
    daemonSet.addVolume(volume);
    container.mount(
      mount.mountPath,
      volume,
      mount.readOnly === undefined ? undefined : { readOnly: mount.readOnly },
    );
  }

  const textfileCollectorVolume = Volume.fromHostPath(
    chart,
    options.textfileCollectorVolumeId,
    options.textfileCollectorVolumeId,
    {
      path: "/var/lib/node_exporter/textfile_collector",
    },
  );
  daemonSet.addVolume(textfileCollectorVolume);
  container.mount(
    "/host/var/lib/node_exporter/textfile_collector",
    textfileCollectorVolume,
  );

  return { serviceAccount, scriptConfigMap, daemonSet };
}
