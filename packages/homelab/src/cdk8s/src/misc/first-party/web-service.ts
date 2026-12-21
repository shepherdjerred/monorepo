import type { Size } from "cdk8s";
import {
  Deployment,
  Service,
  Volume,
  type DeploymentProps,
  type VolumeMount,
} from "cdk8s-plus-31";
import { Construct } from "constructs";
import type { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import type { ServiceMonitor } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import {
  DEFAULT_POD_DNS,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { applyUserNamespaces } from "@shepherdjerred/homelab/cdk8s/src/misc/user-namespaces.ts";
import type {
  PublicHostname,
  TailnetService,
} from "homelab/src/platform-model.ts";
import { httpProbes } from "./kubelet-probes.ts";
import {
  createFirstPartyNetworkPolicies,
  namespacedChart,
  type FirstPartyContainerSpec,
  type FirstPartyNetworkPolicy,
} from "./workload-parts.ts";

/** A container; the construct supplies every container's mounts. */
type ContainerSpec = FirstPartyContainerSpec<"volumeMounts">;

/** A container that runs to completion before the server starts. */
export type FirstPartyInitContainer = ContainerSpec & { name: string };

/** A container that runs beside the server and states its own probes. */
export type FirstPartySidecarContainer = ContainerSpec & { name: string };

/**
 * The server container. Its `http` port and kubelet probes come from the
 * service's `port` and `probes`, and its name is the service's `name` unless
 * it states another.
 */
export type FirstPartyServerContainer = Omit<
  ContainerSpec,
  "name" | "ports" | "startup" | "liveness" | "readiness"
> & { name?: string };

/**
 * A tailnet hostname. `id` is the `TailscaleIngress` construct id, which seeds
 * the Ingress name.
 */
export type FirstPartyTailscaleHost = {
  id: string;
  host: TailnetService;
  /** Explicit Ingress metadata.name; without it cdk8s derives `<chart>-<id>-ingress`. */
  ingressName?: string;
};

export type FirstPartyWebServiceProps = {
  /**
   * The application name: the Deployment's construct id, the server
   * container's default name, the `app` pod and Service label, and the
   * ServiceMonitor's name.
   */
  name: string;
  /** The port the server listens on, exposed as `http`. */
  port: number;
  /**
   * A second port Prometheus scrapes, exposed as `metrics` on the server
   * container and the Service. Without it the ServiceMonitor scrapes `http`.
   */
  metricsPort?: number;
  /** Health endpoints for the kubelet probes; see `httpProbes`. */
  probes: Parameters<typeof httpProbes>[1];
  /**
   * The containers. Called once the Deployment exists and before the data
   * claim, so a 1Password item or other resource created inside it renders
   * between the two, where the services that predate this construct have it.
   */
  containers: () => {
    init?: FirstPartyInitContainer[];
    server: FirstPartyServerContainer;
    /** Containers after the server, in order. */
    sidecars?: FirstPartySidecarContainer[];
  };
  /**
   * Deployment settings beyond the single replica: metadata labels, strategy,
   * pod security context, service account. `podMetadata` replaces the `app`
   * pod label, for a service whose pods carry more labels or, from before
   * this construct, none; without that label no policy can select the app.
   */
  deployment?: Omit<DeploymentProps, "replicas" | "containers">;
  /** ReplicaSets kept for rollback. Defaults to three. */
  revisionHistoryLimit?: number;
  /**
   * Run pods in a Linux user namespace (`spec.hostUsers: false`, GA in K8s v1.36).
   * Opt in for stateless or ZFS-backed workloads that do not require host namespaces.
   */
  hostUsers?: false;
  /**
   * A claim on the NVMe pool mounted into every container at `path`. `id` is
   * the claim's name. The mount is listed ahead of `/tmp` unless `afterTmp`
   * is set, which keeps the order of a pod that predates this construct.
   */
  data?: {
    id: string;
    storage: Size;
    path: string;
    afterTmp?: true;
    readOnly?: true;
  };
  /**
   * `false` leaves out the emptyDir at `/tmp`, for a service whose root
   * filesystem is writable.
   */
  tmp?: false;
  /** An explicit Service name; without it cdk8s derives `<chart>-<name>-service`. */
  serviceName?: string;
  /**
   * Tailnet hostnames, rendered in order. They share one in-cluster blackbox
   * probe of the Service, which requests `probePath`.
   */
  tailscale?: { probePath: string; hosts: FirstPartyTailscaleHost[] };
  /**
   * A route through the Cloudflare tunnel, to the hostname the platform model
   * declares for the Service.
   */
  cloudflare?: {
    /** The TunnelBinding's construct id. */
    id: string;
    /** The model's route, for a Service it cannot be looked up by. */
    hostname?: PublicHostname;
    /** Path of the in-cluster and the public blackbox probe. */
    probePath: string;
  };
  /** The namespace's policies, rendered in order after the ingress. */
  policies: FirstPartyNetworkPolicy[];
};

/** The mounts every container shares: the data claim and `/tmp`. */
function sharedMounts(
  scope: Construct,
  props: FirstPartyWebServiceProps,
  dataVolume: ZfsNvmeVolume | undefined,
): VolumeMount[] {
  const mounts: VolumeMount[] = [];
  if (dataVolume !== undefined && props.data !== undefined)
    mounts.push({
      path: props.data.path,
      volume: Volume.fromPersistentVolumeClaim(
        scope,
        `${props.data.id}-volume`,
        dataVolume.claim,
      ),
      ...(props.data.readOnly === true ? { readOnly: true } : {}),
    });
  if (props.tmp === false) return mounts;
  const tmp = {
    path: "/tmp",
    volume: Volume.fromEmptyDir(scope, `${props.name}-tmp`, "tmp"),
  };
  return props.data?.afterTmp === true ? [tmp, ...mounts] : [...mounts, tmp];
}

/** The hosts the Service is reached on, Tailscale first. */
function exposeService(
  scope: Construct,
  service: Service,
  props: FirstPartyWebServiceProps,
): void {
  for (const { id, host, ingressName } of props.tailscale?.hosts ?? []) {
    new TailscaleIngress(scope, id, {
      ...(ingressName === undefined ? {} : { metadata: { name: ingressName } }),
      service,
      host,
      ...(props.metricsPort === undefined ? {} : { port: props.port }),
      probePath: props.tailscale?.probePath,
    });
  }
  if (props.cloudflare !== undefined) {
    createCloudflareTunnelBinding(scope, props.cloudflare.id, {
      serviceName: service.name,
      ...(props.cloudflare.hostname === undefined
        ? {}
        : { hostname: props.cloudflare.hostname }),
      port: props.port,
      probePath: props.cloudflare.probePath,
      publicProbePath: props.cloudflare.probePath,
    });
  }
}

/**
 * A first-party HTTP service: one Deployment with a single replica, its
 * Service and ServiceMonitor, the hosts it is reached on, and the
 * NetworkPolicies around it.
 *
 * Every container gets a writable emptyDir at `/tmp` unless `tmp` is `false`,
 * since the root filesystem is read-only. Leave out `tailscale` and
 * `cloudflare` for a service only other workloads call.
 *
 * Resources are created in the given scope, not under this construct, so their
 * names do not carry its id: `id` only has to be unique in the chart.
 */
export class FirstPartyWebService extends Construct {
  readonly deployment: Deployment;
  readonly service: Service;
  readonly serviceMonitor: ServiceMonitor;
  readonly policies: KubeNetworkPolicy[];
  /** The data claim, when `data` is given. */
  readonly dataVolume?: ZfsNvmeVolume;

  constructor(scope: Construct, id: string, props: FirstPartyWebServiceProps) {
    super(scope, id);
    const { name, port } = props;
    const { chart, namespace } = namespacedChart(
      scope,
      `FirstPartyWebService(${id})`,
    );
    const labels = { app: name };

    this.deployment = new Deployment(scope, name, {
      podMetadata: { labels },
      dns: DEFAULT_POD_DNS,
      ...props.deployment,
      replicas: 1,
    });
    if (props.hostUsers === false) {
      applyUserNamespaces(this.deployment);
    }

    const containers = props.containers();

    if (props.data !== undefined)
      this.dataVolume = new ZfsNvmeVolume(scope, props.data.id, {
        storage: props.data.storage,
      });
    const volumeMounts = sharedMounts(scope, props, this.dataVolume);
    const metrics =
      props.metricsPort === undefined
        ? []
        : [{ name: "metrics", number: props.metricsPort }];

    for (const init of containers.init ?? []) {
      this.deployment.addInitContainer(
        withCommonProps({ ...init, resources: init.resources, volumeMounts }),
      );
    }
    this.deployment.addContainer(
      withCommonProps({
        ...containers.server,
        resources: containers.server.resources,
        name: containers.server.name ?? name,
        ports: [{ name: "http", number: port }, ...metrics],
        ...httpProbes(port, props.probes),
        volumeMounts,
      }),
    );
    for (const sidecar of containers.sidecars ?? []) {
      this.deployment.addContainer(
        withCommonProps({
          ...sidecar,
          resources: sidecar.resources,
          volumeMounts,
        }),
      );
    }
    setRevisionHistoryLimit(this.deployment, props.revisionHistoryLimit);

    this.service = new Service(scope, `${name}-service`, {
      metadata: {
        ...(props.serviceName === undefined ? {} : { name: props.serviceName }),
        labels,
      },
      selector: this.deployment,
      ports: [
        { name: "http", port },
        ...metrics.map((metric) => ({
          name: metric.name,
          port: metric.number,
        })),
      ],
    });
    this.serviceMonitor = createServiceMonitor(chart, {
      name,
      namespace,
      port: props.metricsPort === undefined ? "http" : "metrics",
      matchLabels: labels,
    });

    exposeService(scope, this.service, props);

    const { podMetadata } = props.deployment ?? {};
    const podsCarryApp =
      podMetadata === undefined || podMetadata.labels?.["app"] === name;
    this.policies = createFirstPartyNetworkPolicies(
      scope,
      props.policies,
      podsCarryApp ? labels : undefined,
    );
  }
}
