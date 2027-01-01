import { z } from "zod";

const ProbeSchema = z.looseObject({});

/** The settings a container can override from its pod. */
const SecurityContextSchema = z.looseObject({
  runAsNonRoot: z.boolean().optional(),
  runAsUser: z.number().optional(),
  seccompProfile: z.looseObject({ type: z.string() }).optional(),
});

export const ContainerSchema = z.looseObject({
  name: z.string(),
  image: z.string().optional(),
  command: z.array(z.string()).optional(),
  args: z.array(z.string()).optional(),
  ports: z
    .array(
      z.looseObject({
        containerPort: z.number(),
        name: z.string().optional(),
      }),
    )
    .optional(),
  env: z
    .array(
      z.looseObject({
        name: z.string(),
        value: z.string().optional(),
        valueFrom: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  envFrom: z.array(z.unknown()).optional(),
  readinessProbe: ProbeSchema.optional(),
  startupProbe: ProbeSchema.optional(),
  restartPolicy: z.string().optional(),
  securityContext: SecurityContextSchema.extend({
    allowPrivilegeEscalation: z.boolean().optional(),
    readOnlyRootFilesystem: z.boolean().optional(),
    capabilities: z
      .looseObject({
        drop: z.array(z.string()).optional(),
        add: z.array(z.string()).optional(),
      })
      .optional(),
  }).optional(),
});

const PodSpecSchema = z.looseObject({
  hostNetwork: z.boolean().optional(),
  terminationGracePeriodSeconds: z.number().optional(),
  containers: z.array(ContainerSchema),
  initContainers: z.array(ContainerSchema).optional(),
  securityContext: SecurityContextSchema.optional(),
});

export const WorkloadSpecSchema = z.object({
  spec: z.looseObject({
    template: z.looseObject({
      metadata: z
        .looseObject({ labels: z.record(z.string(), z.string()).optional() })
        .optional(),
      spec: PodSpecSchema,
    }),
  }),
});

export const LabelSelectorSchema = z.looseObject({
  matchLabels: z.record(z.string(), z.string()).optional(),
  matchExpressions: z
    .array(
      z.object({
        key: z.string(),
        operator: z.enum(["In", "NotIn", "Exists", "DoesNotExist"]),
        values: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

export const NetworkPolicyPeerSchema = z.looseObject({
  podSelector: LabelSelectorSchema.optional(),
  namespaceSelector: LabelSelectorSchema.optional(),
  ipBlock: z
    .looseObject({ cidr: z.string(), except: z.array(z.string()).optional() })
    .optional(),
});

const NetworkPolicyPortSchema = z.looseObject({
  port: z.union([z.number(), z.string()]).optional(),
  endPort: z.number().optional(),
  protocol: z.string().optional(),
});

export const NetworkPolicyPortsSchema = z
  .array(NetworkPolicyPortSchema)
  .optional();

export const NetworkPolicySpecSchema = z.object({
  spec: z.looseObject({
    podSelector: LabelSelectorSchema,
    policyTypes: z.array(z.enum(["Ingress", "Egress"])),
    ingress: z
      .array(
        z.looseObject({
          from: z.array(NetworkPolicyPeerSchema).optional(),
          ports: NetworkPolicyPortsSchema,
        }),
      )
      .optional(),
    egress: z
      .array(
        z.looseObject({
          to: z.array(NetworkPolicyPeerSchema).optional(),
          ports: NetworkPolicyPortsSchema,
        }),
      )
      .optional(),
  }),
});

export const ServiceSpecSchema = z.object({
  spec: z.looseObject({
    selector: z.record(z.string(), z.string()).optional(),
    ports: z
      .array(
        z.looseObject({
          port: z.number(),
          targetPort: z.union([z.number(), z.string()]).optional(),
          protocol: z.string().optional(),
        }),
      )
      .optional(),
  }),
});

export const ApplicationSpecSchema = z.object({
  spec: z.looseObject({
    destination: z.looseObject({ namespace: z.string() }),
    source: z.looseObject({ repoURL: z.string().optional() }).optional(),
    sources: z
      .array(z.looseObject({ repoURL: z.string().optional() }))
      .optional(),
  }),
});
