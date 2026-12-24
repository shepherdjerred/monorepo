import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  MERGE_CI_PRODUCERS,
  MERGE_RELEASE,
  mergeProducerSecretName,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import {
  MergeProducerSchema,
  mergeProducerTokenName,
  type MergeProducer,
} from "@shepherdjerred/ops-model/merge.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { CI_STEP_POD_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/pod-labels.ts";

const temporalProducers = {
  "repo-worker": ["link-rot", "renovate"],
  "scout-worker": [
    "data-dragon",
    "scout-queue-windows",
    "scout-lane-priors",
    "scout-champion-meta",
    "scout-tips",
  ],
  "glitter-context-worker": ["glitter-context"],
} as const satisfies Record<string, readonly MergeProducer[]>;
const hubEgress = {
  to: [
    {
      ...nsPeer("alert-dashboard"),
      podSelector: { matchLabels: { app: "alert-dashboard" } },
    },
  ],
  ports: [tcp(7341)],
};
const ciSteps = {
  matchExpressions: [
    {
      key: CI_STEP_POD_LABEL,
      operator: "In",
      values: Object.values(MERGE_CI_PRODUCERS).flat(),
    },
  ],
};

export function producerTokens(
  chart: Chart,
  release: MergeRelease,
  producers: readonly MergeProducer[] = MergeProducerSchema.options,
): Record<string, EnvValue> {
  if (release.stage === "prepared") return {};
  return Object.fromEntries(
    producers.flatMap((producer) => {
      const itemId = release.producerItems[producer];
      if (itemId === null) return [];
      const name = mergeProducerSecretName(producer);
      const item = onePasswordSecret(chart, name, itemId, { name });
      const secret = Secret.fromSecretName(chart, name + "-secret", item.name);
      const key = mergeProducerTokenName(producer);
      return [[key, EnvValue.fromSecretValue({ secret, key })]];
    }),
  );
}

export function temporalProducerEnv(
  chart: Chart,
  component: keyof typeof temporalProducers,
  release: MergeRelease = MERGE_RELEASE,
) {
  if (release.stage === "prepared") return {};
  new KubeNetworkPolicy(chart, "merge-" + component + "-egress", {
    spec: {
      podSelector: { matchLabels: { component } },
      policyTypes: ["Egress"],
      egress: [hubEgress],
    },
  });
  return producerTokens(chart, release, temporalProducers[component]);
}

export function ciProducerResources(
  chart: Chart,
  namespace: string,
  release: MergeRelease = MERGE_RELEASE,
) {
  if (release.stage === "prepared") return;
  for (const producer of MergeProducerSchema.options) {
    const itemId = release.producerItems[producer];
    if (itemId === null || !Object.hasOwn(MERGE_CI_PRODUCERS, producer))
      continue;
    const name = mergeProducerSecretName(producer);
    onePasswordSecret(chart, name, itemId, {
      name,
      namespace,
    });
  }
  new KubeNetworkPolicy(chart, "merge-producer-egress", {
    metadata: { namespace },
    spec: {
      podSelector: ciSteps,
      policyTypes: ["Egress"],
      egress: [hubEgress],
    },
  });
}

export function mergeCiIngress(release: MergeRelease) {
  return release.stage === "prepared"
    ? []
    : [
        {
          from: [{ ...nsPeer("woodpecker-ci"), podSelector: ciSteps }],
          ports: [tcp(7341)],
        },
      ];
}
