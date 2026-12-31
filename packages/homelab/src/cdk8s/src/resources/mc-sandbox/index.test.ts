import { describe, expect, it } from "vitest";
import { App } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { createMcSandboxChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/mc-sandbox.ts";
import {
  MC_HARNESS_EXPIRES_AT_ANNOTATION,
  MC_SANDBOX_MAX_DEADLINE_SECONDS,
  mcSandboxImageAllowlist,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mc-sandbox/constants.ts";
import {
  MC_SANDBOX_QUALIFICATION_QUOTA,
  MC_SANDBOX_QUOTA,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mc-sandbox/limits.ts";
import { MC_SANDBOX_POD_GUARD_POLICY } from "@shepherdjerred/homelab/cdk8s/src/resources/mc-sandbox/pod-guard.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";

const ManifestSchema = z
  .object({
    kind: z.string(),
    metadata: z
      .object({
        name: z.string(),
        namespace: z.string().optional(),
        labels: z.record(z.string(), z.string()).optional(),
      })
      .loose(),
  })
  .loose();
type Manifest = z.infer<typeof ManifestSchema>;

function manifests(): Manifest[] {
  const app = new App({ outdir: ".test-synth-mc-sandbox" });
  createMcSandboxChart(app);
  return app
    .synthYaml()
    .split(/^---$/m)
    .map((document) => document.trim())
    .filter((document) => document.length > 0)
    .map((document) => ManifestSchema.parse(parseYaml(document)));
}

function find(kind: string, name: string, namespace?: string): Manifest {
  const found = manifests().find(
    (manifest) =>
      manifest.kind === kind &&
      manifest.metadata.name === name &&
      (namespace === undefined || manifest.metadata.namespace === namespace),
  );
  if (found === undefined) {
    throw new Error(`${kind} ${namespace ?? ""}/${name} not synthesized`);
  }
  return found;
}

const RuleSchema = z.object({
  apiGroups: z.array(z.string()),
  resources: z.array(z.string()),
  verbs: z.array(z.string()),
  resourceNames: z.array(z.string()).optional(),
});
const RoleSchema = z.object({ rules: z.array(RuleSchema) }).loose();

function rules(namespace: string): z.infer<typeof RuleSchema>[] {
  return RoleSchema.parse(find("Role", "mc-harness", namespace)).rules;
}

describe("mc-sandbox chart", () => {
  it("enforces the restricted pod security profile", () => {
    const labels = find("Namespace", "mc-sandbox").metadata.labels ?? {};
    for (const mode of ["enforce", "audit", "warn"]) {
      expect(labels[`pod-security.kubernetes.io/${mode}`]).toBe("restricted");
    }
  });

  it("gives the harness identity and default account no token", () => {
    for (const name of ["mc-harness", "default"]) {
      expect(
        z
          .object({ automountServiceAccountToken: z.boolean() })
          .loose()
          .parse(find("ServiceAccount", name, "mc-sandbox"))
          .automountServiceAccountToken,
      ).toBe(false);
    }
  });

  it("anchors remote tokens to an empty Secret, never a stored token", () => {
    const anchor = find(
      "Secret",
      "mc-harness-remote-token-anchor",
      "mc-sandbox",
    );
    expect(anchor).toMatchObject({ type: "Opaque" });
    expect(anchor).not.toHaveProperty("data");
    expect(anchor).not.toHaveProperty("stringData");
    expect(
      manifests().filter(
        (manifest) =>
          manifest.kind === "Secret" &&
          manifest["type"] === "kubernetes.io/service-account-token",
      ),
    ).toEqual([]);
  });

  it("caps the namespace with a canonical-quantity quota", () => {
    const quota = z
      .object({ spec: z.object({ hard: z.record(z.string(), z.string()) }) })
      .loose()
      .parse(find("ResourceQuota", "mc-sandbox-quota", "mc-sandbox"));
    expect(quota.spec.hard).toEqual(
      transitionRendering() ? MC_SANDBOX_QUALIFICATION_QUOTA : MC_SANDBOX_QUOTA,
    );
    for (const value of Object.values(quota.spec.hard)) {
      expect(value).not.toMatch(/000m$/);
    }
  });

  it("declares the existing registry reader consumed by runtime sandbox pods", () => {
    const account = z
      .object({ imagePullSecrets: z.array(z.object({ name: z.string() })) })
      .parse(find("ServiceAccount", "default", "mc-sandbox"));
    expect(account.imagePullSecrets).toEqual([
      { name: "dockerhub-pull-mc-sandbox" },
    ]);
    const reader = find(
      "OnePasswordItem",
      "dockerhub-pull-mc-sandbox",
      "mc-sandbox",
    );
    expect(reader).toMatchObject({
      type: "kubernetes.io/dockerconfigjson",
      spec: {
        itemPath:
          "vaults/v64ocnykdqju4ui6j6pua56xw4/items/ngzmppq52zm7sii6ato2mv3sbi",
      },
    });
    expect(
      manifests().filter(
        (resource) =>
          resource.kind === "OnePasswordItem" &&
          resource.metadata.name === account.imagePullSecrets[0]?.name &&
          resource.metadata.namespace === "mc-sandbox",
      ),
    ).toHaveLength(1);
  });

  it("lets the harness run and reach sandbox pods", () => {
    const sandbox = rules("mc-sandbox");
    const verbsFor = (resource: string) =>
      sandbox
        .filter((rule) => rule.resources.includes(resource))
        .flatMap((rule) => rule.verbs);
    expect(verbsFor("pods").sort()).toEqual(
      ["create", "delete", "get", "list", "watch"].sort(),
    );
    expect(verbsFor("pods/exec")).toEqual(["create"]);
    expect(verbsFor("pods/portforward")).toEqual(["create"]);
    expect(verbsFor("pods/log")).toEqual(["get"]);
  });

  it("never lets the harness mutate the live server", () => {
    const live = rules("minecraft-tsmc");
    const verbs = new Set(live.flatMap((rule) => rule.verbs));
    for (const forbidden of ["patch", "update", "delete", "deletecollection"]) {
      expect(verbs.has(forbidden)).toBe(false);
    }
    expect(
      live.find((rule) => rule.resources.includes("statefulsets")),
    ).toEqual({
      apiGroups: ["apps"],
      resources: ["statefulsets"],
      verbs: ["get"],
      resourceNames: ["minecraft-tsmc"],
    });
    const podAccess = live.find((rule) =>
      rule.resources.includes("pods/portforward"),
    );
    expect(podAccess?.resourceNames).toEqual(["minecraft-tsmc-0"]);
    expect(podAccess?.verbs).toEqual(["create"]);
  });

  it("does not grant the harness a Velero role", () => {
    expect(
      manifests().filter(
        (manifest) => manifest.metadata.namespace === "velero",
      ),
    ).toEqual([]);
  });

  it("binds every role to the impersonated service account", () => {
    for (const namespace of ["mc-sandbox", "minecraft-tsmc"]) {
      const binding = z
        .object({
          subjects: z.array(
            z.object({
              kind: z.string(),
              name: z.string(),
              namespace: z.string(),
            }),
          ),
        })
        .loose()
        .parse(find("RoleBinding", "mc-harness", namespace));
      expect(binding.subjects).toEqual([
        { kind: "ServiceAccount", name: "mc-harness", namespace: "mc-sandbox" },
      ]);
    }
  });

  it("guards sandbox pod shape with a fail-closed admission policy", () => {
    const policy = z
      .object({
        spec: z.object({
          failurePolicy: z.string(),
          validations: z.array(z.object({ expression: z.string() }).loose()),
        }),
      })
      .loose()
      .parse(find("ValidatingAdmissionPolicy", MC_SANDBOX_POD_GUARD_POLICY));
    expect(policy.spec.failurePolicy).toBe("Fail");
    const expressions = policy.spec.validations
      .map((validation) => validation.expression)
      .join("\n");
    expect(expressions).toContain("'mc-harness'");
    expect(expressions).toContain(MC_HARNESS_EXPIRES_AT_ANNOTATION);
    expect(expressions).toContain(
      `activeDeadlineSeconds <= ${MC_SANDBOX_MAX_DEADLINE_SECONDS.toString()}`,
    );
    expect(expressions).toContain("'batch-low'");
    expect(expressions).toContain("'liskov'");
    expect(expressions).toContain("persistentVolumeClaim");
    for (const image of mcSandboxImageAllowlist()) {
      expect(expressions).toContain(`'${image}'`);
    }
    const binding = z
      .object({
        spec: z.object({
          policyName: z.string(),
          validationActions: z.array(z.string()),
        }),
      })
      .loose()
      .parse(
        find("ValidatingAdmissionPolicyBinding", MC_SANDBOX_POD_GUARD_POLICY),
      );
    expect(binding.spec).toEqual({
      policyName: MC_SANDBOX_POD_GUARD_POLICY,
      validationActions: ["Deny"],
    });
  });

  it("allows only upstream tools and explicitly frozen candidate and accepted originals", () => {
    const originals = {
      "shepherdjerred/the-storm-server/candidate": `sha256:${"a".repeat(64)}`,
      "shepherdjerred/the-storm-server/accepted": `sha256:${"b".repeat(64)}`,
    };
    expect(mcSandboxImageAllowlist(originals)).toEqual([
      `itzg/minecraft-server:${versions["itzg/minecraft-server"]}`,
      `docker.io/itzg/minecraft-server:${versions["itzg/minecraft-server"]}`,
      `docker.io/shepherdjerred/the-storm-server@${originals["shepherdjerred/the-storm-server/candidate"]}`,
      `docker.io/shepherdjerred/the-storm-server@${originals["shepherdjerred/the-storm-server/accepted"]}`,
    ]);
    expect(mcSandboxImageAllowlist({})).toHaveLength(2);
    expect(() =>
      mcSandboxImageAllowlist({
        "shepherdjerred/the-storm-server/candidate": "latest",
      }),
    ).toThrow();
    for (const image of mcSandboxImageAllowlist(originals)) {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });
});
