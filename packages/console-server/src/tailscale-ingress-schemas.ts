import { z } from "zod";

const KUBE_DNS_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
const StringMapSchema = z.record(z.string(), z.string());

export type TailscaleIngressTarget = {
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
    labels: StringMapSchema.default({}),
  });
}

export function ingressDocumentSchema(identity: TailscaleIngressTarget) {
  return z.looseObject({
    metadata: kubeObjectHeader().extend({
      annotations: StringMapSchema.default({}),
    }),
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

const ProxyControllerOwnerSchema = z.looseObject({
  apiVersion: z.string(),
  kind: z.string(),
  name: z.string().regex(KUBE_DNS_NAME),
  uid: z.string().min(1),
  controller: z.boolean().optional(),
});

const PodConditionSchema = z.looseObject({
  type: z.string(),
  status: z.string(),
});

const PodIpSchema = z.object({ ip: z.string() });

const PodRuntimeStatusSchema = z.looseObject({
  conditions: z.array(PodConditionSchema).default([]),
  podIPs: z.array(PodIpSchema).optional(),
  podIP: z.string().optional(),
  phase: z.string().optional(),
});

export const ProxyPodSchema = z.looseObject({
  metadata: kubeObjectHeader().extend({
    ownerReferences: z.array(ProxyControllerOwnerSchema).default([]),
  }),
  status: PodRuntimeStatusSchema.optional(),
});

export const ProxyStatefulSetSchema = z.looseObject({
  metadata: kubeObjectHeader(),
  spec: z.looseObject({
    selector: z.object({
      matchLabels: StringMapSchema,
      matchExpressions: z.array(z.unknown()).max(0).optional(),
    }),
    template: z.looseObject({
      metadata: z.looseObject({ labels: StringMapSchema }),
    }),
  }),
});

export const PodListPageSchema = z.looseObject({
  metadata: z.looseObject({ continue: z.string().optional() }).optional(),
  items: z.array(z.record(z.string(), z.unknown())),
});

export type ProxyPod = z.infer<typeof ProxyPodSchema>;
export type ProxyStatefulSet = z.infer<typeof ProxyStatefulSetSchema>;
export type ProxyOwner = z.infer<typeof ProxyControllerOwnerSchema>;
