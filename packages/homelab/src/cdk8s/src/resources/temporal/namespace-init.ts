import { ApiObject, Duration, JsonPatch, type Chart } from "cdk8s";
import type { Service } from "cdk8s-plus-31";
import { EnvValue, Job } from "cdk8s-plus-31";
import { withCommonProps } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { temporalAddress } from "./address.ts";
import { temporalUtilityContainerDefaults } from "./container-defaults.ts";

export type CreateTemporalNamespaceInitJobProps = {
  serverService: Service;
};

export function createTemporalNamespaceInitJob(
  chart: Chart,
  props: CreateTemporalNamespaceInitJobProps,
) {
  const GID = 1000;

  const job = new Job(chart, "temporal-namespace-init", {
    metadata: {
      name: "temporal-namespace-init",
      annotations: {
        // A "Sync" hook (not PostSync) runs during the normal sync phase,
        // ordered by sync-wave alongside regular resources -- unlike
        // PreSync/PostSync, which run strictly before/after every wave. That
        // lets this job sit between temporal-server (implicit wave 0) and the
        // namespace-scoped clients in wave 2: it creates the prod and beta
        // namespaces and registers the Environment/Domain/Trigger/
        // ReleaseCommit typed Search Attributes registerSchedules() needs, so
        // temporal-gateway (syncWave: 2 in ingress-workers.ts) cannot start
        // before they exist. PostSync would run only after every
        // wave-resource is Healthy -- including that gateway, which cannot
        // become healthy until this job has run -- deadlocking the release.
        // The job's own retry loop (`until temporal operator cluster health`)
        // tolerates starting before the server is fully up.
        "argocd.argoproj.io/hook": "Sync",
        // Older policy agents can associate a reused IP with a completed pod.
        // Clean up after sync success and keep failed jobs until retry.
        "argocd.argoproj.io/hook-delete-policy":
          "BeforeHookCreation,HookSucceeded",
        "argocd.argoproj.io/sync-wave": "1",
      },
    },
    securityContext: {
      fsGroup: GID,
    },
    backoffLimit: 6,
    activeDeadline: undefined,
    ttlAfterFinished: Duration.seconds(600),
    podMetadata: {
      labels: {
        app: "temporal-namespace-init",
      },
    },
  });

  job.addContainer(
    withCommonProps({
      name: "namespace-init",
      image: `temporalio/admin-tools:${versions["temporalio/admin-tools"]}`,
      command: ["/bin/sh", "-c"],
      args: [
        [
          // Wait for Temporal frontend to be ready
          "set -eu",
          'echo "Waiting for Temporal frontend..."',
          "until temporal operator cluster health; do sleep 5; done",
          'echo "Temporal frontend is ready"',
          // Production creates the two active control-plane namespaces and
          // registers the search attributes required by schedule actions.
          String.raw`for namespace in prod beta; do if temporal operator namespace describe --namespace "$namespace"; then echo "Temporal $namespace namespace already exists"; else temporal operator namespace create --namespace "$namespace" --retention 720h; fi; temporal operator namespace update --namespace "$namespace" --retention 720h; SEARCH_ATTRIBUTES="$(temporal operator search-attribute list --namespace "$namespace" --output json)"; for ATTRIBUTE in Environment Domain Trigger ReleaseCommit; do if printf "%s" "$SEARCH_ATTRIBUTES" | grep -q "\"$ATTRIBUTE\": \"INDEXED_VALUE_TYPE_KEYWORD\""; then echo "Temporal Search Attribute $ATTRIBUTE already exists in $namespace"; else temporal operator search-attribute create --namespace "$namespace" --name "$ATTRIBUTE" --type Keyword; fi; done; done`,
          'echo "Namespace init complete"',
        ].join(" && "),
      ],
      envVariables: {
        TEMPORAL_ADDRESS: EnvValue.fromValue(
          temporalAddress(props.serverService.name),
        ),
        TEMPORAL_CLI_ADDRESS: EnvValue.fromValue(
          temporalAddress(props.serverService.name),
        ),
      },
      ...temporalUtilityContainerDefaults(),
    }),
  );

  // The API server stores a Job without `hostNetwork: false`, so declaring
  // it makes the stored hook differ from the chart in the immutable pod
  // template. Executors before the hook-aware apply-safety check refused
  // every temporal release over that difference (2026-11-07).
  ApiObject.of(job).addJsonPatch(
    JsonPatch.remove("/spec/template/spec/hostNetwork"),
  );

  return job;
}
