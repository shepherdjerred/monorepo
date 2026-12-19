import type { Chart } from "cdk8s";
import type { Application } from "@shepherdjerred/homelab/cdk8s/generated/imports/argoproj.io.ts";
import { TUNNEL_BINDING_IGNORE_DIFFERENCES } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/apps.ts";
import {
  companionChartName,
  FOLLOWING_COMPANIONS,
} from "@shepherdjerred/homelab/cdk8s/src/resources/companions/names.ts";
import { createFirstPartyApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

/**
 * Companions whose charts declare every TunnelBinding subject default. With
 * `RespectIgnoreDifferences=true`, Argo CD copies an ignored field into the
 * applied object through a JSON merge patch, which replaces the whole live
 * `subjects` list, so ignoring any subject field would keep the old subject
 * forever. These Applications apply their declared subjects instead.
 */
function declaresTunnelSubjects(name: string): boolean {
  return (
    name === companionChartName("minecraft-tsmc") ||
    name === FOLLOWING_COMPANIONS["cloudflare-operator"]
  );
}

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
    ignoreDifferences: declaresTunnelSubjects(name)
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
