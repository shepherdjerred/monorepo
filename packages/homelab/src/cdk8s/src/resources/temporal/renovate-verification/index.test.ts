import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import {
  RENOVATE_VERIFICATION_CONTAINERS,
  RENOVATE_VERIFICATION_IMAGE_PATTERN,
  RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS,
  RENOVATE_VERIFICATION_JOB_NAME_PATTERN,
  RENOVATE_VERIFICATION_NAMESPACE,
  RENOVATE_VERIFICATION_PULL_SECRET,
  RENOVATE_VERIFICATION_RUNNER,
  RENOVATE_VERIFICATION_SEAL_COMMAND,
  RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
  RENOVATE_VERIFICATION_VOLUME_SIZES,
} from "homelab/src/renovate-verification-policy.ts";

const PolicySpec = z.object({
  failurePolicy: z.literal("Fail"),
  matchConstraints: z.object({
    namespaceSelector: z.object({
      matchLabels: z.record(z.string(), z.string()),
    }),
    resourceRules: z.array(
      z.object({
        operations: z.array(z.string()),
        resources: z.array(z.string()),
      }),
    ),
  }),
  matchConditions: z.array(
    z.object({ name: z.string(), expression: z.string() }),
  ),
  validations: z.array(
    z.object({ expression: z.string(), reason: z.literal("Forbidden") }),
  ),
});

function resources() {
  return synthesizeTemporalResources(".test-synth-renovate-verification");
}

describe("Renovate native verification", () => {
  test("renders a tokenless executor, restricted controller RBAC, and fetch-only network paths", () => {
    const rendered = resources();
    const namespace = findTemporalResource(
      rendered,
      "Namespace",
      RENOVATE_VERIFICATION_NAMESPACE,
    );
    expect(namespace.metadata["labels"]).toMatchObject({
      "pod-security.kubernetes.io/enforce": "privileged",
      "pod-security.kubernetes.io/audit": "baseline",
      "pod-security.kubernetes.io/warn": "baseline",
    });
    expect(
      findTemporalResource(
        rendered,
        "ServiceAccount",
        RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
      ),
    ).toMatchObject({
      metadata: { namespace: RENOVATE_VERIFICATION_NAMESPACE },
      automountServiceAccountToken: false,
    });
    expect(
      findTemporalResource(
        rendered,
        "OnePasswordItem",
        RENOVATE_VERIFICATION_PULL_SECRET,
      ),
    ).toMatchObject({
      metadata: { namespace: RENOVATE_VERIFICATION_NAMESPACE },
      type: "kubernetes.io/dockerconfigjson",
    });
    expect(
      findTemporalResource(
        rendered,
        "Role",
        "renovate-verification-controller",
      ),
    ).toMatchObject({
      metadata: { namespace: RENOVATE_VERIFICATION_NAMESPACE },
      rules: [
        {
          apiGroups: [""],
          resources: ["configmaps"],
          verbs: ["create", "get"],
        },
        { apiGroups: ["batch"], resources: ["jobs"], verbs: ["create", "get"] },
        { apiGroups: [""], resources: ["pods"], verbs: ["get", "list"] },
      ],
    });
    expect(
      findTemporalResource(
        rendered,
        "RoleBinding",
        "renovate-verification-controller",
      ),
    ).toMatchObject({
      metadata: { namespace: RENOVATE_VERIFICATION_NAMESPACE },
      roleRef: { kind: "Role", name: "renovate-verification-controller" },
      subjects: [
        {
          kind: "ServiceAccount",
          namespace: "temporal",
          name: "temporal-infra-worker",
        },
      ],
    });
    expect(
      findTemporalResource(
        rendered,
        "NetworkPolicy",
        RENOVATE_VERIFICATION_NAMESPACE,
      ).spec,
    ).toEqual({
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        {
          to: [
            {
              namespaceSelector: {},
              podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
            },
          ],
          ports: [
            { port: 53, protocol: "UDP" },
            { port: 53, protocol: "TCP" },
          ],
        },
        {
          to: [
            {
              ipBlock: {
                cidr: "0.0.0.0/0",
                except: [
                  "10.0.0.0/8",
                  "172.16.0.0/12",
                  "192.168.0.0/16",
                  "100.64.0.0/10",
                ],
              },
            },
          ],
          ports: [{ port: 443, protocol: "TCP" }],
        },
      ],
    });
  });

  test("binds fail-closed shape admission to Jobs, Pods, debug containers, and request ConfigMaps", () => {
    const rendered = resources();
    for (const [name, kinds] of [
      ["jobs", ["jobs"]],
      ["pods", ["pods", "pods/ephemeralcontainers"]],
      ["requests", ["configmaps"]],
    ] as const) {
      const policyName = `renovate-verification-${name}.sjer.red`;
      const spec = PolicySpec.parse(
        findTemporalResource(rendered, "ValidatingAdmissionPolicy", policyName)
          .spec,
      );
      expect(spec.matchConstraints.namespaceSelector.matchLabels).toEqual({
        "kubernetes.io/metadata.name": RENOVATE_VERIFICATION_NAMESPACE,
      });
      expect(
        spec.matchConstraints.resourceRules.flatMap((rule) => rule.resources),
      ).toEqual(kinds);
      const binding = findTemporalResource(
        rendered,
        "ValidatingAdmissionPolicyBinding",
        `${policyName}-binding`,
      );
      expect(binding.spec).toEqual({ policyName, validationActions: ["Deny"] });
    }
  });

  test("pins the execution shape and keeps all test code in the offline verifier", () => {
    const rendered = resources();
    const expressions = (resource: "jobs" | "pods" | "requests") =>
      PolicySpec.parse(
        findTemporalResource(
          rendered,
          "ValidatingAdmissionPolicy",
          `renovate-verification-${resource}.sjer.red`,
        ).spec,
      )
        .validations.map(({ expression }) => expression)
        .join("\n");

    const job = expressions("jobs");
    const pod = expressions("pods");
    for (const checks of [job, pod]) {
      for (const expression of [
        JSON.stringify(RENOVATE_VERIFICATION_IMAGE_PATTERN),
        `variables.fetch.name == "${RENOVATE_VERIFICATION_CONTAINERS.fetch}"`,
        `variables.fetch.command == ${JSON.stringify(["bun", RENOVATE_VERIFICATION_RUNNER, "acquire"])}`,
        `variables.seal.command == ${JSON.stringify(RENOVATE_VERIFICATION_SEAL_COMMAND)}`,
        "variables.seal.securityContext.capabilities.add == ['NET_ADMIN']",
        "size(variables.pod.initContainers) == 2",
        "!variables.pod.automountServiceAccountToken",
        `variables.pod.imagePullSecrets.all(s, s.name == "${RENOVATE_VERIFICATION_PULL_SECRET}")`,
        "variables.pod.ephemeralContainers",
        "variables.pod.hostPID",
        "variables.pod.hostNetwork",
        'm.mountPath == "/git" && (!has(m.readOnly) || !m.readOnly)',
        'm.mountPath == "/workspace/monorepo/.git" && has(m.readOnly) && m.readOnly',
        'm.mountPath == "/acquired-cache" && has(m.readOnly) && m.readOnly',
        'm.name == "tmp" && m.mountPath == "/tmp" && (!has(m.readOnly) || !m.readOnly)',
        "size(variables.pod.volumes) == 5",
        ...Object.entries(RENOVATE_VERIFICATION_VOLUME_SIZES).map(
          ([name, size]) =>
            `(v.name == "${name}" && has(v.emptyDir) && (!has(v.emptyDir.medium) || v.emptyDir.medium == '') && quantity(string(v.emptyDir.sizeLimit)) == quantity("${size}"))`,
        ),
        "!has(variables.verify.securityContext.capabilities.add)",
      ])
        expect(checks).toContain(expression);
    }
    expect(job).toContain(
      `object.spec.activeDeadlineSeconds == ${String(RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS)}`,
    );
    expect(job).toContain("object.spec.backoffLimit == 0");
    expect(pod).toContain("object.metadata.ownerReferences.all");
    expect(expressions("requests")).toContain(
      JSON.stringify(RENOVATE_VERIFICATION_JOB_NAME_PATTERN),
    );
    expect(expressions("requests")).toContain(
      "object.immutable && size(object.data) == 1",
    );
  });
});

describe("Renovate native verification terminating GC cleanup", () => {
  test("exempts only terminating GC finalizer cleanup with unchanged content across all three policies", () => {
    const rendered = resources();
    const noFinalizersAdded =
      "(!has(object.metadata.finalizers) || object.metadata.finalizers.all(f, has(oldObject.metadata.finalizers) && f in oldObject.metadata.finalizers))";
    const terminatingPrefix =
      "request.operation == 'UPDATE' && (!has(request.subResource) || request.subResource == '') && has(object.metadata.deletionTimestamp) && has(oldObject.metadata.deletionTimestamp)";

    const expectedConditions = [
      [
        "renovate-verification-jobs.sjer.red",
        `!(${terminatingPrefix} && object.spec == oldObject.spec && ${noFinalizersAdded})`,
      ],
      [
        "renovate-verification-pods.sjer.red",
        `!(${terminatingPrefix} && object.spec == oldObject.spec && ${noFinalizersAdded})`,
      ],
      [
        "renovate-verification-requests.sjer.red",
        `!(${terminatingPrefix} && ((!has(object.data) && !has(oldObject.data)) || (has(object.data) && has(oldObject.data) && object.data == oldObject.data)) && ((!has(object.binaryData) && !has(oldObject.binaryData)) || (has(object.binaryData) && has(oldObject.binaryData) && object.binaryData == oldObject.binaryData)) && ((!has(object.immutable) && !has(oldObject.immutable)) || (has(object.immutable) && has(oldObject.immutable) && object.immutable == oldObject.immutable)) && ${noFinalizersAdded})`,
      ],
    ] as const;

    for (const [policyName, expectedExpression] of expectedConditions) {
      const spec = PolicySpec.parse(
        findTemporalResource(rendered, "ValidatingAdmissionPolicy", policyName)
          .spec,
      );
      expect(spec.matchConditions).toEqual([
        {
          name: "not-terminating-gc-cleanup",
          expression: expectedExpression,
        },
      ]);
    }
  });
});
