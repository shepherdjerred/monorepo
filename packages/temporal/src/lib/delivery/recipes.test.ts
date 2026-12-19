import { describe, expect, test } from "vitest";
import { TOFU_STACK_POLICIES } from "@shepherdjerred/ops-model/platform-policy.ts";
import { deliveryTofuGrants } from "homelab/src/delivery-platform-grants.ts";
import { deliveryJobManifest } from "./job-manifest.ts";
import {
  DELIVERY_JOB_BOOTSTRAP,
  DeliveryJobRequestSchema,
  deliveryJobArchive,
  type DeliveryJobRequest,
} from "#shared/delivery-job.ts";

const snapshot = {
  kind: "tofu-plan" as const,
  stack: "github" as const,
  source: {
    id: "build/5",
    sourceRevision: "e".repeat(40),
    repositoryId: 1,
    pipelineNumber: 5,
    ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/5",
  },
  prerequisites: [],
  policyFingerprint: "f".repeat(64),
};
const request: DeliveryJobRequest = {
  deploymentId: "deployment/plan",
  stageKey: "tofu-plan",
  recipe: "tofu-plan",
  runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
  sourceRevision: "e".repeat(40),
  input: snapshot,
};
const archive = {
  uri: "s3://delivery-artifacts/stacks/github/abc.tar",
  digest: `sha256:${"1".repeat(64)}`,
};

function secretEnvRefs(job: ReturnType<typeof deliveryJobManifest>) {
  return job
    .spec!.template.spec!.containers[0]!.env!.filter(
      (entry) => entry.valueFrom?.secretKeyRef !== undefined,
    )
    .map(
      (entry) => `${entry.valueFrom?.secretKeyRef?.name ?? "?"}/${entry.name}`,
    );
}

describe("reviewed isolated deployment Job recipes", () => {
  test("infrastructure recipes accept only the exact source-owned stacks and action", () => {
    expect(deliveryTofuGrants("cloudflare")).toContainEqual({
      env: "CLOUDFLARE_API_TOKEN",
      secret: "ci-cloudflare-credentials",
      key: "CLOUDFLARE_API_TOKEN",
    });
    const originalPolicy = TOFU_STACK_POLICIES["anthropic-federation"];
    TOFU_STACK_POLICIES["anthropic-federation"] = {
      mode: "reviewed-plan",
      prerequisites: [],
    };
    try {
      expect(deliveryTofuGrants("anthropic-federation")).toEqual([
        {
          env: "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
          secret: "ci-seaweedfs-credentials",
          key: "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
        },
        {
          env: "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
          secret: "ci-seaweedfs-credentials",
          key: "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
        },
        {
          env: "ANTHROPIC_ADMIN_API_KEY",
          secret: "anthropic-federation-tofu-credentials",
          key: "ANTHROPIC_ADMIN_API_KEY",
        },
        {
          env: "OP_SERVICE_ACCOUNT_TOKEN",
          secret: "anthropic-federation-tofu-credentials",
          key: "OP_SERVICE_ACCOUNT_TOKEN",
        },
        {
          env: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
          secret: "anthropic-federation-tofu-credentials",
          key: "TOFU_STATE_ENCRYPTION_PASSPHRASE",
        },
        {
          env: "ANTHROPIC_ADMIN_ORGANIZATION_ID",
          secret: "anthropic-federation-tofu-credentials",
          key: "ANTHROPIC_ADMIN_ORGANIZATION_ID",
        },
        {
          env: "ANTHROPIC_ADMIN_FEDERATION_RULE_ID",
          secret: "anthropic-federation-tofu-credentials",
          key: "ANTHROPIC_ADMIN_FEDERATION_RULE_ID",
        },
        {
          env: "ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID",
          secret: "anthropic-federation-tofu-credentials",
          key: "ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID",
        },
        {
          env: "DELIVERY_PLAN_ENCRYPTION_PASSPHRASE",
          secret: "delivery-plan-encryption",
          key: "DELIVERY_PLAN_ENCRYPTION_PASSPHRASE",
        },
      ]);
    } finally {
      TOFU_STACK_POLICIES["anthropic-federation"] = originalPolicy;
    }
    expect(
      deliveryTofuGrants("anthropic").some(
        (grant) =>
          grant.env === "OP_SERVICE_ACCOUNT_TOKEN" ||
          grant.env.startsWith("ANTHROPIC_ADMIN_FEDERATION_") ||
          grant.env.startsWith("ANTHROPIC_ADMIN_ORGANIZATION_") ||
          grant.env.startsWith("ANTHROPIC_ADMIN_SERVICE_ACCOUNT_"),
      ),
    ).toBe(false);
    for (const stack of [
      "anthropic-federation",
      "apple",
      "apple-portal",
      "argocd",
      "asuswrt",
      "backblaze",
      "application-secrets",
      "github;echo injected",
    ]) {
      expect(() => deliveryTofuGrants(stack)).toThrow();
    }
    expect(() =>
      deliveryTofuGrants({ stack: "github", action: "destroy" }),
    ).toThrow();
  });
  test("the root-release recipe no longer exists", () => {
    expect(
      DeliveryJobRequestSchema.safeParse({ ...request, recipe: "root-release" })
        .success,
    ).toBe(false);
    expect(DELIVERY_JOB_BOOTSTRAP).not.toContain("root-release");
  });
  test("a stack archive adds only the read-only artifact reader grant and changes the Job identity", () => {
    const checkout = deliveryJobManifest(request);
    const archived = deliveryJobManifest({
      ...request,
      input: { snapshot, archive },
    });
    expect(deliveryJobArchive(request)).toBeUndefined();
    expect(
      deliveryJobArchive({ ...request, input: { snapshot, archive } }),
    ).toEqual(archive);
    expect(archived.metadata?.name).not.toBe(checkout.metadata?.name);
    expect(secretEnvRefs(archived)).toEqual([
      ...secretEnvRefs(checkout),
      "delivery-archive-reader/DELIVERY_ARCHIVE_READER_ACCESS_KEY_ID",
      "delivery-archive-reader/DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY",
    ]);
    expect(() =>
      deliveryJobManifest({
        ...request,
        input: { snapshot, archive: { ...archive, uri: "https://evil/x.tar" } },
      }),
    ).toThrow();
  });
  test("the bootstrap verifies the archive digest before extracting it", () => {
    const branch = DELIVERY_JOB_BOOTSTRAP.split(
      'if [ -n "$archive_uri" ]; then',
    )
      .at(-1)
      ?.split("fi\n")[0];
    if (branch === undefined) throw new Error("Archive branch is missing");
    expect(branch).toContain(
      "aws --endpoint-url https://seaweedfs-s3.tailnet-1a49.ts.net s3 cp",
    );
    expect(branch).toContain('test "$observed_digest" = "$archive_digest"');
    expect(branch.indexOf('test "$observed_digest"')).toBeLessThan(
      branch.indexOf("tar -xf"),
    );
    expect(branch).toContain(
      "export DELIVERY_STACK_ARCHIVE_DIR=/workspace/stack",
    );
    expect(DELIVERY_JOB_BOOTSTRAP).not.toContain(
      'DELIVERY_ARCHIVE_READER_SECRET_ACCESS_KEY="',
    );
  });
  test("the bootstrap discards the previous Job's extracted stack before extracting", () => {
    // The stage claim is persistent. A stack whose files were renamed or
    // removed (HCL replaced by a synthesized main.tf.json) must not inherit
    // the earlier archive's members, or OpenTofu loads both configurations.
    const discard = DELIVERY_JOB_BOOTSTRAP.split("\n").find(
      (line) =>
        line.startsWith("rm -rf ") &&
        line.split(" ").includes("/workspace/stack"),
    );
    if (discard === undefined)
      throw new Error("The bootstrap keeps the previous stack archive");
    expect(DELIVERY_JOB_BOOTSTRAP.indexOf(discard)).toBeLessThan(
      DELIVERY_JOB_BOOTSTRAP.indexOf(
        "tar -xf /workspace/tmp/stack-archive.tar -C /workspace/stack",
      ),
    );
    expect(DELIVERY_JOB_BOOTSTRAP).toContain("mkdir -p /workspace/stack");
  });
});
