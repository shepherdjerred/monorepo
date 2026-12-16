import type { Chart } from "cdk8s";
import {
  KubeRole,
  KubeRoleBinding,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import {
  deliveryArgoPolicy,
  deliveryArgoAccounts,
  DELIVERY_ARGO_SERVER_SETTINGS,
} from "./delivery-rbac.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  humanArgoCdPolicyRows,
  humanArgoCdSettings,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/argocd-human-access.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { createArgoCdNetworkPolicies } from "./argocd-network-policies.ts";

export const PROMETHEUS_HEALTH_LUA = `local hs = {
  status = "Progressing",
  message = "Waiting for Prometheus reconciliation and availability"
}
if obj.status == nil or obj.status.conditions == nil then
  return hs
end

local available = nil
local reconciled = nil
for _, condition in ipairs(obj.status.conditions) do
  if condition.observedGeneration == obj.metadata.generation then
    if condition.type == "Available" then
      available = condition
    elseif condition.type == "Reconciled" then
      reconciled = condition
    end
  end
end

-- A failed reconciliation must win even when the previous pods are Ready.
if reconciled ~= nil and reconciled.status == "False" then
  hs.status = "Degraded"
  hs.message = reconciled.message or reconciled.reason or "Prometheus reconciliation failed"
  return hs
end

if available == nil then
  return hs
end
hs.message = available.message or available.reason or hs.message
if available.status == "True" then
  if reconciled ~= nil and reconciled.status == "True" then
    hs.status = "Healthy"
    hs.message = "All instances are available and reconciled"
  end
elseif available.reason ~= "NoPodReady" and available.reason ~= "SomePodsNotReady" then
  hs.status = "Degraded"
end
return hs`;

export const ARGO_APPLICATION_HEALTH_LUA = `hs = {}
hs.status = "Progressing"
hs.message = "Waiting for Application status"
if obj.status == nil then
  return hs
end

if obj.status.conditions ~= nil then
  for _, condition in ipairs(obj.status.conditions) do
    if condition.type == "ComparisonError" or
       condition.type == "InvalidSpecError" or
       condition.type == "SyncError" or
       condition.type == "UnknownError" or
       condition.type == "DeletionError" then
      hs.status = "Degraded"
      hs.message = condition.message or condition.type
      return hs
    end
  end
end

local syncStatus = nil
local syncRevision = nil
if obj.status.sync ~= nil then
  syncStatus = obj.status.sync.status
  syncRevision = obj.status.sync.revision
end

local healthStatus = nil
local healthMessage = nil
if obj.status.health ~= nil then
  healthStatus = obj.status.health.status
  healthMessage = obj.status.health.message
end

local operationPhase = nil
local operationRevision = nil
local operationMessage = nil
if obj.status.operationState ~= nil then
  operationPhase = obj.status.operationState.phase
  operationMessage = obj.status.operationState.message
  if obj.status.operationState.syncResult ~= nil then
    operationRevision = obj.status.operationState.syncResult.revision
  end
end

if operationPhase == "Running" or operationPhase == "Terminating" then
  hs.status = "Progressing"
  hs.message = operationMessage or ("Application operation is " .. operationPhase)
  return hs
end

if operationPhase == "Failed" or operationPhase == "Error" then
  -- A failure stops mattering once it belongs to a superseded revision, or once
  -- the application has converged anyway. ArgoCD never re-runs a sync for an
  -- application it already considers Synced, so a failure recorded against one
  -- that later reached Synced and Healthy can never clear: blocking on it wedges
  -- every root health wave behind a child with nothing left to converge, which
  -- is what took main CI down for two days. A rejected apply leaves the resource
  -- OutOfSync or Degraded, so a genuinely broken child still blocks here.
  --
  -- This is deliberately more forgiving than
  -- operationIsReadyForCurrentRevision in argocd-application-readiness.ts,
  -- which still refuses a same-revision failure. The two gate different things:
  -- this customization orders ArgoCD's own sync waves, where a permanent block
  -- is unrecoverable, while that predicate gates the CI release, where refusing
  -- fails one build that a retry can clear. A failed hook on the revision under
  -- release therefore still stops the release without stranding the cluster.
  local failedOtherRevision =
    operationRevision ~= nil
    and syncRevision ~= nil
    and operationRevision ~= syncRevision
  local convergedSinceFailure = syncStatus == "Synced" and healthStatus == "Healthy"
  if not failedOtherRevision and not convergedSinceFailure then
    hs.status = "Degraded"
    hs.message = operationMessage or ("Application operation is " .. operationPhase)
    return hs
  end
elseif operationPhase ~= nil and operationPhase ~= "Succeeded" then
  hs.status = "Degraded"
  hs.message = "Application has unknown operation phase " .. operationPhase
  return hs
end

if syncStatus ~= "Synced" then
  hs.status = "Progressing"
  if syncRevision ~= nil and operationRevision ~= nil and syncRevision ~= operationRevision then
    hs.message = "Application is not Synced; last operation targeted another revision"
  else
    hs.message = "Application is not Synced"
  end
  return hs
end

if healthStatus ~= nil then
  hs.status = healthStatus
  hs.message = healthMessage or ""
end
return hs`;

/** Objects the root renders beside the Application; the `argocd-companion` companion chart renders the same objects under transition rendering. */
export function createArgoCdResources(chart: Chart): void {
  // The Network worker verifies the exact Media sync before resuming an
  // interrupted Files rollout. No listing, sync, or other Application access.
  const reader = new KubeRole(chart, "media-rollout-reader", {
    metadata: { name: "media-rollout-reader", namespace: "argocd" },
    rules: [
      {
        apiGroups: ["argoproj.io"],
        resources: ["applications"],
        resourceNames: ["media"],
        verbs: ["get"],
      },
    ],
  });
  new KubeRoleBinding(chart, "media-rollout-binding", {
    metadata: { name: "media-rollout-reader", namespace: "argocd" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: reader.name,
    },
    subjects: [
      { kind: "ServiceAccount", name: "media-network", namespace: "media" },
    ],
  });
  createIngress(chart, "argocd-ingress", {
    namespace: "argocd",
    service: "argocd-server",
    port: 443,
    hosts: [tailnetService("argocd")],
    proxyClass: "medium",
    // argocd-server's in-cluster cert is self-signed (see the noTlsVerify
    // comment below) — the blackbox probe needs the same TLS-skip treatment.
    probeModule: "https_2xx_insecure",
  });
  createArgoCdNetworkPolicies(chart);
}

/**
 * ArgoCD's public tunnel. A TunnelBinding is cloudflare-operator's custom
 * resource and ArgoCD precedes every other Application environment, so from
 * the cutover the cloudflare-operator environment deploys it after the
 * operator; the root keeps rendering it right after ArgoCD's other objects.
 */
export function createArgoCdTunnel(chart: Chart): void {
  // argocd-server defaults to HTTPS-only on its single pod port (8080 with TLS
  // auto-detection). The Service exposes port 80 → 8080 which returns 307
  // redirect-to-HTTPS for plain HTTP — and cloudflared's default origin is
  // http://, producing an infinite 307 loop and breaking the CI ArgoCD health
  // check. Target HTTPS explicitly.
  //
  // `noTlsVerify: true` is a deliberate trade-off, not an oversight. argocd-server
  // generates its own self-signed cert at install time (stored in the `argocd-secret`
  // Secret, key `tls.crt`); there is no external CA to verify against, so the only
  // way to "verify" would be to pin the cert in cloudflared's trust store and
  // re-sync on every argocd reinstall. The actual auth boundary on this endpoint
  // is the ArgoCD bearer token (Authorization header) — TLS-verify would only
  // matter against an attacker that can already MITM in-cluster pod-to-pod
  // traffic between cloudflared and argocd-server. Nothing below TLS protects
  // that path: the CNI is flannel (VXLAN over the LAN, unencrypted), and
  // NetworkPolicies are not enforced today (the planned enforcer is
  // kube-network-policies, which filters but does not encrypt). The hop is
  // still TLS-encrypted; only the server's identity goes unverified. If we
  // ever issue argocd-server a cert from a real CA (cert-manager + private
  // intermediate), revisit and remove this flag.
  createCloudflareTunnelBinding(chart, "argocd-cf-tunnel", {
    serviceName: "argocd-server",
    namespace: "argocd",
    protocol: "https",
    noTlsVerify: true,
    port: 443,
    // Must match the createIngress registration above — both register the
    // same backend probe, and argocd-server's self-signed cert needs the
    // TLS-skip module.
    probeModule: "https_2xx_insecure",
  });
}

export function createArgoCdApp(chart: Chart) {
  createArgoCdResources(chart);
  createArgoCdTunnel(chart);

  const argoCdValues: HelmValuesForChart<"argo-cd"> = {
    global: {
      domain: tailnetService("argocd").fqdn,
      // Disable the upstream chart's default Ingress-only NetworkPolicies
      // (which include wide-open `argocd-server` `ingress: [{}]` and
      // `namespaceSelector: {}` on every metrics port) because NetworkPolicies
      // are additive; `createArgoCdNetworkPolicies` (`argocd-companion`) owns
      // both Ingress and Egress for every `argocd` component.
      networkPolicy: {
        create: false,
      },
    },
    // Baseline requests (no limits) so ArgoCD isn't BestEffort — without them the
    // GitOps layer is first in line for eviction under memory pressure. Values
    // are 30d steady-state usage.
    controller: {
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      resources: {
        requests: {
          cpu: "250m",
          memory: "1Gi",
        },
      },
    },
    redis: {
      exporter: {
        enabled: true,
        resources: {
          requests: {
            cpu: "10m",
            memory: "32Mi",
          },
        },
      },
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      resources: {
        requests: {
          cpu: "25m",
          memory: "64Mi",
        },
      },
    },
    redisSecretInit: {
      resources: {
        requests: {
          cpu: "10m",
          memory: "32Mi",
        },
      },
    },
    server: {
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      // Memory requests across ArgoCD follow each component's measured p95
      // working set (7d, 2026-10-31): server 88Mi, applicationset 121Mi,
      // repo-server 110Mi (render bursts reach 3.8Gi), dex 34Mi.
      resources: {
        requests: {
          cpu: "50m",
          memory: "96Mi",
        },
      },
    },
    applicationSet: {
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      resources: {
        requests: {
          cpu: "25m",
          memory: "128Mi",
        },
      },
    },
    notifications: {
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      resources: {
        requests: {
          cpu: "10m",
          memory: "128Mi",
        },
      },
    },
    repoServer: {
      metrics: {
        enabled: true,
        serviceMonitor: {
          enabled: true,
          additionalLabels: {
            release: "prometheus",
          },
        },
      },
      resources: {
        requests: {
          cpu: "100m",
          memory: "128Mi",
        },
      },
    },
    dex: {
      resources: {
        requests: {
          cpu: "10m",
          memory: "64Mi",
        },
      },
    },
    configs: {
      cm: {
        ...DELIVERY_ARGO_SERVER_SETTINGS,
        // exec.enabled toggles the ArgoCD UI pod-terminal (kubectl exec). Kept
        // off: argocd-server is internet-reachable via the Cloudflare tunnel and
        // an enabled terminal turns an admin-credential compromise into in-pod
        // RCE. The woodpecker account only has the release workflow's application
        // sync/get access plus root-app manifest override, not exec.
        "exec.enabled": false,
        "timeout.reconciliation": "60s",
        "statusbadge.enabled": true,
        "accounts.woodpecker": "apiKey",
        "accounts.woodpecker.enabled": false,
        ...deliveryArgoAccounts(),
        ...humanArgoCdSettings(),
        // ArgoCD removed built-in Application CR health in 1.8. Restore the
        // documented app-of-apps check so the root app inherits child app and
        // workload health without widening the Woodpecker account's RBAC.
        "resource.customizations.health.argoproj.io_Application":
          ARGO_APPLICATION_HEALTH_LUA,
        // A single-replica rollout reports NoPodReady while its init container
        // runs. Treat it like SomePodsNotReady, bounded by the sync timeout;
        // require current-generation reconciliation and availability for health.
        "resource.customizations.health.monitoring.coreos.com_Prometheus":
          PROMETHEUS_HEALTH_LUA,
        // A newly-created cert-manager Certificate reports Ready=False with
        // reason DoesNotExist while it creates its target Secret. ArgoCD's
        // documented generic Certificate health check classifies every False
        // condition as Degraded, which terminates a sync wave during normal
        // issuance. Preserve terminal Ready failures and the separate
        // Issuing=False failure condition while letting that exact controller
        // transition remain bounded by the operation timeout.
        "resource.customizations.health.cert-manager.io_Certificate": `hs = {}
hs.status = "Progressing"
hs.message = "Waiting for certificate"
if obj.status ~= nil and obj.status.conditions ~= nil then
  local ready = nil
  local failedIssuing = nil
  for _, condition in ipairs(obj.status.conditions) do
    if condition.type == "Ready" then
      ready = condition
    elseif condition.type == "Issuing" and
           condition.status == "False" and
           condition.reason ~= "Issued" then
      failedIssuing = condition
    end
  end
  if ready ~= nil and ready.status == "True" then
    hs.status = "Healthy"
    if ready.message ~= nil then
      hs.message = ready.message
    end
    return hs
  end
  if failedIssuing ~= nil then
    hs.status = "Degraded"
    if failedIssuing.message ~= nil then
      hs.message = failedIssuing.message
    end
    return hs
  end
  if ready ~= nil then
    if ready.message ~= nil then
      hs.message = ready.message
    end
    if ready.status == "False" and ready.reason ~= "DoesNotExist" then
      hs.status = "Degraded"
    end
  end
end
return hs`,
        // Exclude ephemeral Velero resources from tracking
        "resource.exclusions": `- apiGroups:
  - velero.io
  kinds:
  - Backup
  - Restore
  - PodVolumeBackup
  - PodVolumeRestore`,
      },
      rbac: {
        // The release step reconciles the exact child revisions published by
        // the coordinated Helm release, so it needs sync access to the same
        // project-wide Application set it can already read. Suspending
        // repository-backed child auto-sync uses a manifest override only on
        // the root app-of-apps Application. Receipt publication updates only
        // that root Application after independent release verification.
        "policy.default": "",
        "policy.csv": [deliveryArgoPolicy(), ...humanArgoCdPolicyRows()].join(
          "\n",
        ),
      },
    },
  };

  return helmApplication(chart, {
    name: "argocd",
    namespace: "argocd",
    chart: "argo-cd",
    // https://argoproj.github.io/argo-helm/
    repoUrl: "https://argoproj.github.io/argo-helm/",
    targetRevision: versions["argo-cd"],
    valuesObject: argoCdValues,
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
