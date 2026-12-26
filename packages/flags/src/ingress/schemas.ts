import { z } from "zod";

export const KUBE_DNS_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
const StringMap = z.record(z.string(), z.string());
export const CodedFailure = z.object({ code: z.string() });

type IngressTarget = {
  readonly serviceName: string;
  readonly port: number;
  readonly host: string;
};

function kubeObjectHeader() {
  return z.looseObject({
    name: z.string().regex(KUBE_DNS_NAME),
    namespace: z.string().regex(KUBE_DNS_NAME),
    uid: z.string().min(1),
    resourceVersion: z.string().min(1),
    deletionTimestamp: z.string().nullable().optional(),
    labels: StringMap.default({}),
  });
}

export function ingressDocument(identity: IngressTarget) {
  return z.looseObject({
    metadata: kubeObjectHeader().extend({ annotations: StringMap.default({}) }),
    spec: z.looseObject({
      ingressClassName: z.literal("tailscale"),
      defaultBackend: z.looseObject({
        service: z.looseObject({
          name: z.literal(identity.serviceName),
          port: z.object({ number: z.literal(identity.port) }),
        }),
      }),
      tls: z.tuple([
        z.looseObject({ hosts: z.tuple([z.literal(identity.host)]) }),
      ]),
      rules: z.array(z.unknown()).max(0).optional(),
    }),
  });
}

const ProxyControllerOwner = z.looseObject({
  apiVersion: z.string(),
  kind: z.string(),
  name: z.string().regex(KUBE_DNS_NAME),
  uid: z.string().min(1),
  controller: z.boolean().optional(),
});

const PodConditionEntry = z.looseObject({
  type: z.string(),
  status: z.string(),
});

const PodIpEntry = z.object({ ip: z.string() });

const PodRuntimeStatus = z.looseObject({
  conditions: z.array(PodConditionEntry).default([]),
  podIPs: z.array(PodIpEntry).optional(),
  podIP: z.string().optional(),
  phase: z.string().optional(),
});

export const ProxyPodDocument = z.looseObject({
  metadata: kubeObjectHeader().extend({
    ownerReferences: z.array(ProxyControllerOwner).default([]),
  }),
  status: PodRuntimeStatus.optional(),
});

export const ProxyStatefulSetDocument = z.looseObject({
  metadata: kubeObjectHeader(),
  spec: z.looseObject({
    selector: z.object({
      matchLabels: StringMap,
      matchExpressions: z.array(z.unknown()).max(0).optional(),
    }),
    template: z.looseObject({
      metadata: z.looseObject({ labels: StringMap }),
    }),
  }),
});

export const PodListPage = z.looseObject({
  metadata: z.looseObject({ continue: z.string().optional() }).optional(),
  items: z.array(z.record(z.string(), z.unknown())),
});
