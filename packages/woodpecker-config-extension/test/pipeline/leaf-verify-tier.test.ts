import { createHash, generateKeyPairSync } from "node:crypto";
import { createSigner, httpbis } from "http-message-signatures";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { createApp } from "#src/app.ts";
import {
  DISABLED_PERFORMANCE,
  type PerformanceOptions,
} from "#src/performance-config.ts";
import { performanceSteps } from "#src/pipeline/performance.ts";
import {
  RAM_SCRATCH,
  RAM_SCRATCH_PROFILES,
  withRamScratchResources,
} from "#src/pipeline/ram-scratch.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import {
  MAX_LEAF_VERIFY_FILES,
  TURBO_VERIFY_LEAF_TIER,
  TURBO_VERIFY_TIER,
  VERIFY_TIER,
  isLeafVerifyPr,
  verifyResourceTier,
} from "#src/pipeline/tiers.ts";
import fixture from "#test-fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import { TEST_IMAGES } from "#test-identity";

const keys = generateKeyPairSync("ed25519");
const catalogJson = JSON.stringify({
  entries: Object.entries(TEST_IMAGES.catalog).map(([name, ref]) => ({
    name,
    value: ref.slice(name.length + 1),
  })),
});

const StringMap = z.record(z.string(), z.string());
const WorkflowSchema = z.object({
  labels: StringMap,
  steps: z.array(
    z.object({
      backend_options: z.object({
        kubernetes: z.object({
          labels: StringMap,
          resources: z.object({
            requests: StringMap,
            limits: StringMap,
          }),
        }),
      }),
    }),
  ),
});

const none = () => Promise.resolve(undefined);

async function postVerifyWorkflow(
  overrides: Record<string, unknown>,
  options: {
    readonly scratch?: boolean;
    readonly approved?: boolean;
    readonly workflow?: string;
  } = {},
) {
  const perf: PerformanceOptions = {
    ...DISABLED_PERFORMANCE,
    scratch: options.scratch === true,
  };
  const app = createApp({
    deliveryPublicationEnabled: () => Promise.resolve(true),
    performanceOptions: () => Promise.resolve(perf),
    publicKey: () => Promise.resolve(keys.publicKey),
    imageFetcher: (file) =>
      Promise.resolve(
        file.endsWith("catalog.json")
          ? catalogJson
          : `sha256:${"a".repeat(64)}`,
      ),
    compareChangedFiles: none,
    changedBase: none,
    verifyBase: none,
    imageReleaseBase: none,
    automationHeadApproved: () => Promise.resolve(options.approved === true),
  });

  const payload = JSON.stringify({
    repo: fixture.repo,
    pipeline: { ...fixture.pipeline, ...overrides },
  });
  const digest = createHash("sha256").update(payload).digest("base64");
  const endpoint = "http://localhost/ciconfig";
  const signed = await httpbis.signMessage(
    {
      key: createSigner(keys.privateKey, "ed25519", "leaf-tier-test"),
      fields: ["@request-target", "content-digest"],
    },
    {
      method: "POST",
      url: endpoint,
      headers: {
        "content-digest": `sha-256=:${digest}:`,
        "content-type": "application/json",
      },
    },
  );

  const headers = new Headers();
  for (const [key, value] of Object.entries(signed.headers)) {
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const res = await app.request(
    new Request(endpoint, { method: "POST", headers, body: payload }),
  );
  expect(res.status).toBe(200);

  const envelope = z
    .object({
      configs: z.array(z.object({ name: z.string(), data: z.string() })),
    })
    .parse(await res.json());
  const name = `.woodpecker/${options.workflow ?? "verify"}.yaml`;
  const config = envelope.configs.find((entry) => entry.name === name);
  if (config === undefined) {
    throw new Error(`Missing ${name}`);
  }
  return WorkflowSchema.parse(parse(config.data));
}

describe("TURBO_VERIFY_LEAF_TIER", () => {
  test("halves Kueue CPU and memory requests while keeping VERIFY_TIER hard limits", () => {
    expect(TURBO_VERIFY_LEAF_TIER).toEqual({
      cpuRequest: "4",
      cpuLimit: VERIFY_TIER.cpuLimit,
      memoryRequest: "10Gi",
      memoryLimit: VERIFY_TIER.memoryLimit,
      ephemeralStorageRequest: VERIFY_TIER.ephemeralStorageRequest,
      ephemeralStorageLimit: VERIFY_TIER.ephemeralStorageLimit,
    });
  });

  test("ram-scratch raises memoryLimit to 36Gi without inflating leaf requests back to 20Gi", () => {
    const scratched = withRamScratchResources(
      TURBO_VERIFY_LEAF_TIER,
      RAM_SCRATCH,
    );
    expect(scratched).toEqual({
      ...TURBO_VERIFY_LEAF_TIER,
      memoryLimit: "36Gi",
    });
    expect(withRamScratchResources(TURBO_VERIFY_TIER, RAM_SCRATCH)).toEqual(
      RAM_SCRATCH_PROFILES.verify.resources,
    );

    const steps = buildPipelineSteps({
      images: TEST_IMAGES,
      changedBase: "",
      verifyResources: TURBO_VERIFY_LEAF_TIER,
    });
    const withPerf = performanceSteps(
      steps,
      { ...DISABLED_PERFORMANCE, scratch: true },
      false,
    );
    const verify = withPerf.find((step) => step.key === "verify");
    expect(verify?.ramScratch).toBe(true);
    expect(verify?.resources).toEqual({
      ...TURBO_VERIFY_LEAF_TIER,
      memoryLimit: "36Gi",
    });
  });
});

describe("isLeafVerifyPr", () => {
  test("accepts pull_request touching 1 or 2 small leaf packages", () => {
    expect(
      isLeafVerifyPr("pull_request", ["packages/golink/src/index.ts"]),
    ).toBe(true);
    expect(
      isLeafVerifyPr("pull_request", [
        "packages/golink/src/index.ts",
        "packages/golink/test/index.test.ts",
      ]),
    ).toBe(true);
    expect(
      isLeafVerifyPr("pull_request", [
        "packages/golink/src/index.ts",
        "packages/feeds/src/feed.ts",
      ]),
    ).toBe(true);
    expect(
      verifyResourceTier("pull_request", ["packages/alert-dashboard/src/a.ts"]),
    ).toEqual(TURBO_VERIFY_LEAF_TIER);
  });

  test("fails closed on empty or truncated diffs", () => {
    expect(isLeafVerifyPr("pull_request", [])).toBe(false);
    const truncated = Array.from(
      { length: MAX_LEAF_VERIFY_FILES },
      (_, index) => `packages/golink/src/file-${index.toString()}.ts`,
    );
    expect(isLeafVerifyPr("pull_request", truncated)).toBe(false);
    expect(verifyResourceTier("pull_request", [])).toEqual(TURBO_VERIFY_TIER);
  });

  test("fails closed on root, script, CI, or malformed paths", () => {
    const rootOrInvalid = [
      "package.json",
      "bun.lock",
      "turbo.json",
      ".oxlintrc.json",
      "scripts/verify.ts",
      "ci/scripts/toolchain.sh",
      "packages/README.md",
      "/packages/golink/src/index.ts",
      "packages/golink/",
      "packages/golink/../homelab/src/index.ts",
      "packages/./golink/src/index.ts",
      String.raw`packages\golink\src\index.ts`,
    ];
    for (const file of rootOrInvalid) {
      expect(isLeafVerifyPr("pull_request", [file]), file).toBe(false);
      expect(
        isLeafVerifyPr("pull_request", ["packages/golink/src/index.ts", file]),
        `mixed ${file}`,
      ).toBe(false);
    }
  });

  test("fails closed when touching more than 2 distinct leaf packages", () => {
    expect(
      isLeafVerifyPr("pull_request", [
        "packages/golink/src/index.ts",
        "packages/feeds/src/index.ts",
        "packages/streambot/src/index.ts",
      ]),
    ).toBe(false);
  });

  test("fails closed on heavy-toolchain or high-fan-out shared packages", () => {
    const nonLeafPackages = [
      "the-storm",
      "ts-mc-docs",
      "homelab",
      "homelab-cdktn",
      "docs",
      "tasknotes-windows",
      "tasknotes-macos",
      "tasknotes-apple",
      "tasknotes-server",
      "scout-for-lol",
      "temporal",
      "oxlint-config",
      "eslint-config",
      "config",
      "feature-flags",
      "script-kit",
      "ops-model",
      "version-catalog",
      "design-system",
      "loaded",
      "console-ui",
      "toolkit",
      "woodpecker-config-extension",
    ];
    for (const pkg of nonLeafPackages) {
      expect(
        isLeafVerifyPr("pull_request", [`packages/${pkg}/src/index.ts`]),
        pkg,
      ).toBe(false);
      expect(
        isLeafVerifyPr("pull_request", [
          "packages/golink/src/index.ts",
          `packages/${pkg}/src/index.ts`,
        ]),
        `mixed ${pkg}`,
      ).toBe(false);
    }
  });

  test("fails closed on push, manual, and non-normalized events", () => {
    for (const event of [
      "push",
      "manual",
      "tag",
      "cron",
      "pull_request_metadata",
    ]) {
      expect(
        isLeafVerifyPr(event, ["packages/golink/src/index.ts"]),
        event,
      ).toBe(false);
    }
  });
});

describe("app verify tier wiring", () => {
  test("buildPipelineSteps defaults to full TURBO_VERIFY_TIER for dump-steps worst-case budget", () => {
    const steps = buildPipelineSteps({ images: TEST_IMAGES, changedBase: "" });
    const verify = steps.find((step) => step.key === "verify");
    expect(verify?.resources).toEqual(TURBO_VERIFY_TIER);
  });

  test("leaf PR selects TURBO_VERIFY_LEAF_TIER and preserves 4 CPU / 10Gi under RAM scratch", async () => {
    const plain = await postVerifyWorkflow({
      event: "pull_request",
      changed_files: [
        "packages/golink/src/index.ts",
        "packages/feeds/src/rss.ts",
      ],
    });
    expect(plain.labels["ci-pool"]).toBe("pr");
    expect(plain.steps[0]?.backend_options.kubernetes.resources).toEqual({
      requests: { cpu: "4", memory: "10Gi", "ephemeral-storage": "2Gi" },
      limits: { cpu: "12", memory: "24Gi", "ephemeral-storage": "40Gi" },
    });

    const scratched = await postVerifyWorkflow(
      {
        event: "pull_request",
        changed_files: ["packages/golink/src/index.ts"],
      },
      { scratch: true },
    );
    expect(
      scratched.steps[0]?.backend_options.kubernetes.labels[RAM_SCRATCH.label],
    ).toBe(RAM_SCRATCH.profile);
    expect(scratched.steps[0]?.backend_options.kubernetes.resources).toEqual({
      requests: { cpu: "4", memory: "10Gi", "ephemeral-storage": "2Gi" },
      limits: { cpu: "12", memory: "36Gi", "ephemeral-storage": "40Gi" },
    });
  });

  test("ready_for_review metadata transition on a leaf PR selects TURBO_VERIFY_LEAF_TIER", async () => {
    const ready = await postVerifyWorkflow({
      event: "pull_request_metadata",
      pr_draft: false,
      event_reason: ["ready_for_review"],
      changed_files: ["packages/golink/src/index.ts"],
    });
    expect(
      ready.steps[0]?.backend_options.kubernetes.resources.requests,
    ).toEqual({
      cpu: "4",
      memory: "10Gi",
      "ephemeral-storage": "2Gi",
    });
  });

  test.each([true, false])(
    "trusted main pushes keep full limits with scratch %s",
    async (scratch) => {
      const emitted = await postVerifyWorkflow(
        {
          event: "push",
          branch: "main",
          changed_files: ["packages/golink/src/index.ts"],
        },
        { scratch },
      );
      expect(emitted.steps[0]?.backend_options.kubernetes.resources).toEqual({
        requests: { cpu: "5", memory: "16Gi", "ephemeral-storage": "2Gi" },
        limits: {
          cpu: "12",
          memory: scratch ? "36Gi" : "24Gi",
          "ephemeral-storage": "40Gi",
        },
      });
    },
  );

  test.each([
    ["push", "playwright-e2e", "2500m"],
    ["push", "playwright-apps-e2e", "2500m"],
    ["push", "playwright-media-e2e", "3"],
    ["manual", "playwright-e2e", "3"],
    ["manual", "playwright-apps-e2e", "3"],
  ] as const)("%s %s keeps browser limits", async (event, workflow, cpu) => {
    const emitted = await postVerifyWorkflow(
      { event, branch: "main", changed_files: ["package.json"] },
      { workflow },
    );
    expect(emitted.steps[0]?.backend_options.kubernetes.resources).toEqual({
      requests: { cpu, memory: "4Gi", "ephemeral-storage": "2Gi" },
      limits: { cpu: "8", memory: "12Gi", "ephemeral-storage": "20Gi" },
    });
  });

  test("main manual, empty diff, root file, and heavy package PRs always use TURBO_VERIFY_TIER", async () => {
    const fullRequests = {
      cpu: "7",
      memory: "20Gi",
      "ephemeral-storage": "2Gi",
    };

    const cases: { name: string; overrides: Record<string, unknown> }[] = [
      {
        name: "main manual touching single leaf file",
        overrides: {
          event: "manual",
          branch: "main",
          changed_files: ["packages/golink/src/index.ts"],
        },
      },
      {
        name: "PR with empty changed_files",
        overrides: {
          event: "pull_request",
          changed_files: [],
        },
      },
      {
        name: "PR touching root package.json",
        overrides: {
          event: "pull_request",
          changed_files: ["packages/golink/src/index.ts", "package.json"],
        },
      },
      {
        name: "PR touching heavy package",
        overrides: {
          event: "pull_request",
          changed_files: ["packages/the-storm/build.gradle.kts"],
        },
      },
      {
        name: "PR touching >2 leaf packages",
        overrides: {
          event: "pull_request",
          changed_files: [
            "packages/golink/src/a.ts",
            "packages/feeds/src/b.ts",
            "packages/streambot/src/c.ts",
          ],
        },
      },
    ];

    for (const testCase of cases) {
      const emitted = await postVerifyWorkflow(testCase.overrides, {
        scratch: true,
      });
      expect(
        emitted.steps[0]?.backend_options.kubernetes.resources.requests,
        testCase.name,
      ).toEqual(fullRequests);
      expect(
        emitted.steps[0]?.backend_options.kubernetes.resources.limits["memory"],
        testCase.name,
      ).toBe("36Gi");
    }
  });

  test("credentialless hosted automation PR stays on full TURBO_VERIFY_TIER", async () => {
    const emitted = await postVerifyWorkflow(
      {
        event: "pull_request",
        author: "renovate[bot]",
        sender: "renovate[bot]",
        changed_files: ["packages/golink/src/index.ts"],
      },
      { approved: false },
    );
    expect(
      emitted.steps[0]?.backend_options.kubernetes.resources.requests,
    ).toEqual({
      cpu: "7",
      memory: "20Gi",
      "ephemeral-storage": "2Gi",
    });
  });
});
