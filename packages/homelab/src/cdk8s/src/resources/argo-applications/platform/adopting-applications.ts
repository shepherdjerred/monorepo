import type { Chart } from "cdk8s";
import type { Application } from "@shepherdjerred/homelab/cdk8s/generated/imports/argoproj.io.ts";
import { TUNNEL_BINDING_IGNORE_DIFFERENCES } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/apps.ts";
import {
  companionChartName,
  FOLLOWING_COMPANIONS,
} from "@shepherdjerred/homelab/cdk8s/src/resources/companions/names.ts";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

/**
 * Adopting Applications whose charts declare every TunnelBinding subject
 * default, so their sync must apply the rendered `subjects` list unchanged.
 * The CRD's `subjects` list is atomic: with RespectIgnoreDifferences, any
 * ignored field inside it makes ArgoCD copy the whole live list into the
 * applied object, which keeps the old service (Minecraft) or the old TLS
 * settings (ArgoCD's `caPool` and `noTlsVerify`) forever.
 */
const ARGOCD_TUNNEL = FOLLOWING_COMPANIONS["cloudflare-operator"];
if (ARGOCD_TUNNEL === undefined)
  throw new Error("cloudflare-operator has no following companion chart");
const DECLARED_TUNNEL_SUBJECTS: ReadonlySet<string> = new Set([
  companionChartName("minecraft-tsmc"),
  ARGOCD_TUNNEL,
]);

/**
 * An Application the root never renders: Delivery creates it at the window's
 * ownership flip from its catalog recipe, and it adopts objects the root
 * applied (the cluster baseline charts and the upstream services' companion
 * charts). Server-side apply and the root's TunnelBinding ignore rule keep
 * that adoption free of field-manager and operator-default churn. A compound
 * recipe syncs a companion before its upstream Application, so the companion
 * creates the destination namespace on a cold start or after a deletion.
 */
export function createAdoptingApplication(
  chart: Chart,
  name: string,
  namespace: string,
): Application {
  return createFirstPartyApplication(chart, {
    name,
    namespace,
    ignoreDifferences: DECLARED_TUNNEL_SUBJECTS.has(name)
      ? []
      : [TUNNEL_BINDING_IGNORE_DIFFERENCES],
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: [
        "CreateNamespace=true",
        "ServerSideApply=true",
        "RespectIgnoreDifferences=true",
      ],
    },
  });
}
