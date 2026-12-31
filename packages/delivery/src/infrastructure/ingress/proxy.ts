import {
  createTrustedTailscaleProxyAddresses,
  TailscaleIngressIdentityError,
} from "@shepherdjerred/console-server";
import { DELIVERY_TAILSCALE_INGRESS as target } from "@shepherdjerred/ops-model/delivery-ingress.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  readIngressKubernetes,
  type IngressKubernetesReader,
} from "./kubernetes.ts";

const DELIVERY_INGRESS_IDENTITY = {
  ...target,
  serviceName: "delivery",
  port: 7353,
  host: "delivery",
  directory: "/var/run/delivery-ingress",
} as const;

/** No cached addresses: fence the current Ingress UID, owner chain and ready Pod IP twice for each human request. */
export function createTrustedProxyAddresses(
  read: IngressKubernetesReader = readIngressKubernetes,
) {
  const resolve = createTrustedTailscaleProxyAddresses(
    DELIVERY_INGRESS_IDENTITY,
    {
      read,
      reportFailure: null,
    },
  );
  return async (): Promise<string[]> => {
    try {
      return await resolve();
    } catch (error) {
      if (error instanceof DeliveryError) throw error;
      if (error instanceof TailscaleIngressIdentityError) {
        if (error.cause instanceof DeliveryError) throw error.cause;
        if (error.reason === "verification_failed") {
          throw new DeliveryError(
            "PAUSED",
            "Current private ingress proxy identity could not be verified; retry after the operator reconciles its Ingress and ready Pods",
          );
        }
      }
      throw new DeliveryError(
        "PAUSED",
        "Private ingress identity verification returned invalid or unavailable Kubernetes metadata",
      );
    }
  };
}
