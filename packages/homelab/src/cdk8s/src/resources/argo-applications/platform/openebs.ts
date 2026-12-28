import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { Namespace } from "cdk8s-plus-31";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { CI_NODE_TOLERATION } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { firstPartyImageRepository } from "@shepherdjerred/version-catalog/image-registry";
import { dockerHubPullSecretName } from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { catalogPin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createOpenEBSNamespace(chart: Chart): void {
  new Namespace(chart, `openebs-namespace`, {
    metadata: {
      name: `openebs`,
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * OpenEBS LocalPV provisioner and ZFS CSI controller reconcile PVCs and
 * snapshots exclusively through the Kubernetes API (the CSI node DaemonSet
 * runs `hostNetwork: true`). Deny all ingress and allow only DNS and API
 * server egress.
 */
export function createOpenEbsNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "openebs-netpol", {
    metadata: {
      name: "openebs-netpol",
      namespace: "openebs",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });
}

export function createOpenEBSApp(chart: Chart) {
  createOpenEBSNamespace(chart);
  createOpenEbsNetworkPolicy(chart);

  const openEBSValues: HelmValuesForChart<"openebs"> = {
    engines: {
      replicated: {
        mayastor: {
          enabled: false,
        },
      },
      local: {
        lvm: {
          enabled: false,
        },
      },
    },
    "zfs-localpv": {
      imagePullSecrets: [{ name: dockerHubPullSecretName("openebs") }],
      zfsPlugin: {
        image: {
          registry: "",
          repository: firstPartyImageRepository("zfs-driver"),
          // Upstream always joins repository:tag. Keep its required tag as a
          // label; only the frozen dependency's digest selects the image.
          tag: '{{ printf "selected@%s" (last (splitList "@" (required `Delivery requires image:zfs-driver` (get (get (.Values.delivery | default dict) "dependencies" | default dict) "zfs-driver")))) }}',
        },
      },
      zfsNode: {
        driverRegistrar: {
          image: {
            tag: catalogPin("sig-storage/csi-node-driver-registrar"),
          },
        },
        encrKeysDir: "/var",
        // The CSI node plugin must run on liskov to provision/mount the
        // CI cache volumes on its local ZFS pool.
        tolerations: [CI_NODE_TOLERATION],
        // Baseline request (no limits) so the CSI driver isn't BestEffort —
        // losing it to eviction breaks all volume operations on the node.
        resources: {
          requests: {
            cpu: "50m",
            memory: "128Mi",
          },
        },
      },
      zfsController: {
        resizer: {
          image: {
            tag: catalogPin("sig-storage/csi-resizer"),
          },
        },
        snapshotter: {
          image: {
            tag: catalogPin("sig-storage/csi-snapshotter"),
          },
        },
        snapshotController: {
          image: {
            tag: catalogPin("sig-storage/snapshot-controller"),
          },
        },
        provisioner: {
          image: {
            tag: catalogPin("sig-storage/csi-provisioner"),
          },
        },
        // Each controller container's measured p95 working set is 31-53Mi
        // (7d, 2026-10-31).
        resources: {
          requests: {
            cpu: "25m",
            memory: "64Mi",
          },
        },
      },
    },
    loki: {
      enabled: false,
    },
    alloy: {
      enabled: false,
    },
  };

  return helmApplication(chart, {
    name: "openebs",
    namespace: "openebs",
    chart: "openebs",
    repoUrl: "https://openebs.github.io/openebs",
    targetRevision: versions.openebs,
    // `localpv-provisioner.{localpv,helperPod}.image.tag` are valid subchart
    // values omitted from the generated OpenEBS type.
    uncheckedValuesObject: {
      ...openEBSValues,
      "localpv-provisioner": {
        localpv: {
          image: {
            tag: catalogPin("openebs/provisioner-localpv"),
          },
        },
        helperPod: {
          image: {
            tag: catalogPin("openebs/linux-utils"),
          },
        },
      },
    },
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
