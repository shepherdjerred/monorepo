import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { parse } from "yaml";
import { createApp } from "#src/app.ts";
import type { StackSelection } from "#src/github-stack.ts";
import { stackReceiptName } from "@shepherdjerred/ops-model/merge-stack.ts";
import { assertDeclaredCheckout } from "#src/checkout/declared.ts";
import {
  DISABLED_PERFORMANCE,
  type PerformanceOptions,
} from "#src/performance-config.ts";
import fixture from "./fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import { TEST_IMAGES } from "./identity.ts";
import {
  ConfigResponseSchema,
  createSignedConfigRequest,
  createTestSigningKeyPair,
  TEST_CATALOG_JSON,
} from "./signed-request.ts";

const BOT = "long-summer-intern[bot]";
const { publicKey, privateKey } = createTestSigningKeyPair();
const catalog = TEST_CATALOG_JSON;

/** Default-branch manual lanes and performance flags a harness may enable. */
type HarnessLanes = {
  readonly stack?: StackSelection;
  readonly maintenance?: boolean;
  readonly extended?: boolean;
  readonly supersedeMain?: boolean;
  readonly performance?: Partial<PerformanceOptions>;
};

function harness(
  approved: boolean | Error = false,
  trustedGateImage?: string,
  cacheEnabled = false,
  lanes: HarnessLanes = {},
) {
  const imageFetcher = vi.fn((file: string) =>
    Promise.resolve(
      file.endsWith("catalog.json") ? catalog : `sha256:${"a".repeat(64)}`,
    ),
  );
  const base = vi.fn(() => Promise.resolve(undefined));
  const changedBase = vi.fn((): Promise<string | undefined> =>
    Promise.resolve(undefined),
  );
  const cancelSupersededPr = vi.fn(() => Promise.resolve());
  const cancelSupersededMain = vi.fn(() => Promise.resolve());
  const sourceCacheEnabled = vi.fn(() => Promise.resolve(cacheEnabled));
  const automationHeadApproved = vi.fn(() =>
    typeof approved === "boolean"
      ? Promise.resolve(approved)
      : Promise.reject(approved),
  );
  const performance = lanes.performance;
  const app = createApp({
    stackSelection: () => Promise.resolve(lanes.stack),
    deliveryPublicationEnabled: () => Promise.resolve(true),
    maintenanceEnabled: () => Promise.resolve(lanes.maintenance === true),
    extendedVerifyEnabled: () => Promise.resolve(lanes.extended === true),
    supersedeMainEnabled: () => Promise.resolve(lanes.supersedeMain === true),
    sourceCacheEnabled,
    ...(performance === undefined
      ? {}
      : {
          performanceOptions: () =>
            Promise.resolve({ ...DISABLED_PERFORMANCE, ...performance }),
        }),
    ...(trustedGateImage === undefined ? {} : { trustedGateImage }),
    publicKey: () => Promise.resolve(publicKey),
    imageFetcher,
    compareChangedFiles: () => Promise.resolve(undefined),
    changedBase,
    verifyBase: base,
    imageReleaseBase: base,
    cancelSupersededPr,
    cancelSupersededMain,
    automationHeadApproved,
  });
  return {
    app,
    imageFetcher,
    base,
    compareChangedFiles: () => Promise.resolve(undefined),
    changedBase,
    cancelSupersededPr,
    cancelSupersededMain,
    sourceCacheEnabled,
    automationHeadApproved,
  };
}

async function request(
  overrides: Record<string, unknown> = {},
  repoId = fixture.repo.id,
) {
  return createSignedConfigRequest(
    privateKey,
    {
      author: BOT,
      sender: BOT,
      changed_files: ["packages/toolkit/src/handlers/pr.ts"],
      ...overrides,
    },
    repoId,
  );
}

describe("registered top PR", () => {
  const base = "a".repeat(40);
  const verification = {
    base,
    members: [
      { pr: 3120, headSha: "b".repeat(40) },
      { pr: 3121, headSha: fixture.pipeline.commit },
    ],
  };
  const proposal = { branch: "parent", refspec: "top:parent" };
  test("the cumulative comparison selects earlier lanes and anchors verify without enabling publication", async () => {
    const { app } = harness(false, TEST_IMAGES.base, true, {
      stack: {
        credentialless: false,
        verification,
        paths: ["ci/ci-playwright/DIGEST", "packages/homelab/example.ts"],
      },
    });
    const res = await app.request(await request(proposal));
    expect(res.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await res.json());
    const byKey = (key: string) =>
      configs.find((item) => item.name === ".woodpecker/" + key + ".yaml")
        ?.data;
    for (const key of ["verify", "playwright-e2e"]) {
      expect(byKey(key)).toContain(
        "git merge-base --is-ancestor " + base + " " + "b".repeat(40),
      );
      expect(byKey(key)).toContain("export CI_CHANGED_BASE=" + base);
      expect(byKey(key)).not.toContain("CI_COMMIT_TARGET_BRANCH");
    }
    expect(byKey("pr-dryrun")).toBeDefined();
    const name = stackReceiptName(base, verification.members);
    expect(name.length).toBeLessThanOrEqual(63);
    expect(byKey("ci-complete")).toContain(name);
    expect(byKey(name)).toContain("skip_clone: true");
    expect(byKey(name)).not.toContain("ci-pool: main");
    expect(byKey("images")).toBeUndefined();
    expect(byKey("helm-push")).toBeUndefined();
  });

  test("uncertain cumulative paths include the PR browser exception and never select default-only releases", async () => {
    const { app } = harness(false, TEST_IMAGES.base, true, {
      stack: { credentialless: false, verification },
    });
    const res = await app.request(await request(proposal));
    const { configs } = ConfigResponseSchema.parse(await res.json());
    const names = configs.map((item) => item.name);
    expect(names).toContain(".woodpecker/playwright-e2e.yaml");
    expect(names).not.toContain(".woodpecker/helm-push.yaml");
  });

  test("drafts, unapproved ancestors and hosted heads never emit cumulative evidence", async () => {
    for (const scenario of [
      { input: { pr_draft: true }, credentialless: false },
      { input: {}, credentialless: true },
      { input: { author: "renovate[bot]" }, credentialless: false },
    ]) {
      const { app } = harness(false, TEST_IMAGES.base, true, {
        stack: { credentialless: scenario.credentialless, verification },
      });
      const res = await app.request(
        await request({ ...proposal, ...scenario.input }),
      );
      const { configs } = ConfigResponseSchema.parse(await res.json());
      expect(configs.map((item) => item.name)).not.toContain(
        ".woodpecker/ci-complete.yaml",
      );
      expect(JSON.stringify(configs)).not.toContain("stack-main-");
    }
  });
});

describe("signed repository bot pipeline authorization", () => {
  test.each([
    { event: "tag", branch: "", ref: "refs/tags/v1.0.0", refspec: "" },
    {
      event: "push",
      branch: "feature/scratch",
      ref: "refs/heads/feature/scratch",
      refspec: "",
    },
    { event: "pull_request_closed" },
  ])(
    "events that select no work emit no workflows, so no pipeline is recorded: %j",
    async (event) => {
      const { app, imageFetcher, sourceCacheEnabled, base, changedBase } =
        harness();
      const response = await app.request(await request(event));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ configs: [] });
      // A no-work event has no use for the forge reads a real graph needs.
      expect(imageFetcher).not.toHaveBeenCalled();
      expect(sourceCacheEnabled).not.toHaveBeenCalled();
      expect(base).not.toHaveBeenCalled();
      expect(changedBase).not.toHaveBeenCalled();
    },
  );
  test("source cache canaries use the signed source refspec and keep PR storage separate", async () => {
    const image = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"a".repeat(64)}`;
    const { app, sourceCacheEnabled } = harness(false, image, true);
    const response = await app.request(
      await request({ branch: "main", refspec: "ci-canary/source-cache:main" }),
    );
    expect(response.status).toBe(200);
    expect(sourceCacheEnabled).toHaveBeenCalledExactlyOnceWith(
      "ci-canary/source-cache",
    );
    const configs = ConfigResponseSchema.parse(await response.json());
    const verify = configs.configs.find(
      (config) => config.name === ".woodpecker/verify.yaml",
    );
    expect(verify?.data).toContain(
      "woodpecker-source-pr:/woodpecker/source-cache",
    );
    expect(verify?.data).not.toContain("woodpecker-source-main");
  });

  test("unapproved hosted automation cannot opt into shared source storage", async () => {
    const { app, sourceCacheEnabled } = harness(false, TEST_IMAGES.base, true);
    const response = await app.request(
      await request({
        author: "renovate[bot]",
        sender: "renovate[bot]",
        refspec: "ci-canary/unapproved:main",
      }),
    );
    expect(response.status).toBe(200);
    expect(sourceCacheEnabled).not.toHaveBeenCalled();
    const configs = ConfigResponseSchema.parse(await response.json());
    expect(
      configs.configs.every(
        (config) => !config.data.includes("woodpecker-source-"),
      ),
    ).toBe(true);
  });

  test("generates real verification workflows for a same-repository bot PR", async () => {
    const { app, imageFetcher } = harness();
    const response = await app.request(await request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configs: expect.arrayContaining([
        expect.objectContaining({ name: ".woodpecker/verify.yaml" }),
        expect.objectContaining({ name: ".woodpecker/ci-complete.yaml" }),
      ]),
    });
    expect(imageFetcher).toHaveBeenCalled();
  });

  test.each([
    {
      event: "pull_request_closed",
      author: "shepherdjerred",
      sender: "shepherdjerred-merge[bot]",
    },
    {
      event: "pull_request_metadata",
      event_reason: ["edited"],
      author: "shepherdjerred",
      sender: "cubic-dev-ai[bot]",
    },
    {
      event: "pull_request_metadata",
      event_reason: ["edited"],
      author: "shepherdjerred",
      sender: "shepherdjerred-merge[bot]",
    },
  ])(
    "non-work PR lifecycle webhooks from non-CI bots on trusted PRs return empty configs instead of 403: %j",
    async (overrides) => {
      const { app, imageFetcher, changedBase, cancelSupersededPr } = harness();
      const response = await app.request(await request(overrides));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ configs: [] });
      expect(imageFetcher).not.toHaveBeenCalled();
      expect(changedBase).not.toHaveBeenCalled();
      expect(cancelSupersededPr).not.toHaveBeenCalled();
    },
  );

  test.each([
    { sender: "mallory" },
    { author: "mallory" },
    { author: "mallory", event: "pull_request_closed", sender: "mallory" },
    {
      event: "pull_request_metadata",
      event_reason: ["ready_for_review"],
      author: "shepherdjerred",
      sender: "cubic-dev-ai[bot]",
    },
    { from_fork: true },
    {
      from_fork: true,
      event: "pull_request_closed",
      author: "shepherdjerred",
      sender: "cubic-dev-ai[bot]",
    },
    { author: "app/long-summer-intern" },
  ])("refuses %j before reading forge data", async (overrides) => {
    const { app, imageFetcher, base, changedBase, cancelSupersededPr } =
      harness();
    const response = await app.request(await request(overrides));
    expect(response.status).toBe(403);
    expect(changedBase).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({
      error: "actor is not permitted to run CI",
    });
    expect(imageFetcher).not.toHaveBeenCalled();
    expect(base).not.toHaveBeenCalled();
    expect(cancelSupersededPr).not.toHaveBeenCalled();
  });

  test("a trusted bot name cannot admit an unsigned request", async () => {
    const { app, imageFetcher } = harness();
    const unsigned = await request();
    unsigned.headers.delete("signature");
    unsigned.headers.delete("signature-input");
    const response = await app.request(unsigned);
    expect(response.status).toBe(401);
    expect(imageFetcher).not.toHaveBeenCalled();
  });
});

describe("signed maintenance routing", () => {
  const manual = {
    event: "manual",
    branch: "main",
    ref: "refs/heads/main",
    variables: { CI_MAINTENANCE_KIND: "release-notes" },
  };
  test("disabled maintenance refuses a signed request", async () => {
    const response = await harness().app.request(await request(manual));
    expect(response.status).toBe(403);
  });
  test.each([
    { event: "push" },
    { event: "pull_request" },
    { branch: "feature" },
    {
      variables: {
        CI_MAINTENANCE_KIND: "release-notes",
        TOFU_PLATFORM_PLAN: "openai",
      },
    },
    { variables: { CI_MAINTENANCE_KIND: "unknown" } },
  ])("refuses a forged maintenance scope %j", async (change) => {
    const { app } = harness(false, undefined, false, { maintenance: true });
    const response = await app.request(await request({ ...manual, ...change }));
    expect(response.status).toBe(400);
  });
  test.each(["release-notes", "ci-images"])(
    "emits one %s workflow in the maintenance pool at main priority",
    async (kind) => {
      const { app, base, changedBase } = harness(false, undefined, false, {
        maintenance: true,
      });
      const response = await app.request(
        await request({ ...manual, variables: { CI_MAINTENANCE_KIND: kind } }),
      );
      const body = ConfigResponseSchema.parse(await response.json());
      expect(body.configs.map((config) => config.name)).toEqual([
        `.woodpecker/maintenance-${kind}.yaml`,
      ]);
      expect(body.configs[0]?.data).toContain("ci-pool: maintenance");
      expect(body.configs[0]?.data).toContain("priority-class: ci-main");
      expect(body.configs[0]?.data).toContain("group: ci-maintenance");
      expect(base).not.toHaveBeenCalled();
      expect(changedBase).not.toHaveBeenCalled();
    },
  );
  test("main moving during submission emits no maintenance writes", async () => {
    const { app } = harness(false, undefined, false, { maintenance: true });
    const response = await app.request(
      await request({
        ...manual,
        variables: {
          ...manual.variables,
          CI_MAINTENANCE_SOURCE: "b".repeat(40),
        },
      }),
    );
    const body = ConfigResponseSchema.parse(await response.json());
    expect(body.configs.map((config) => config.name)).toEqual([
      ".woodpecker/maintenance-superseded.yaml",
    ]);
  });
  const verified = "b".repeat(40);
  const gate = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
  const behindTip = {
    ...manual,
    variables: { ...manual.variables, CI_MAINTENANCE_SOURCE: verified },
  };
  test("a request for the verified commit behind the tip checks out that commit", async () => {
    const { app, changedBase } = harness(false, gate, true, {
      maintenance: true,
    });
    changedBase.mockResolvedValue(verified);
    const response = await app.request(await request(behindTip));
    const body = ConfigResponseSchema.parse(await response.json());
    expect(body.configs.map((config) => config.name)).toEqual([
      ".woodpecker/maintenance-release-notes.yaml",
    ]);
    expect(body.configs[0]?.data).toContain(`checkout.sh`);
    expect(body.configs[0]?.data).toContain(verified);
    expect(body.configs[0]?.data).not.toContain(fixture.pipeline.commit);
    expect(changedBase).toHaveBeenCalledOnce();
  });
  test("a pinned image refresh reports the commit it checks out, which only the declared source admits (#21090)", async () => {
    const { app, changedBase } = harness(false, gate, true, {
      maintenance: true,
    });
    changedBase.mockResolvedValue(verified);
    const response = await app.request(
      await request({
        ...behindTip,
        variables: { ...behindTip.variables, CI_MAINTENANCE_KIND: "ci-images" },
      }),
    );
    const body = ConfigResponseSchema.parse(await response.json());
    const Container = z.object({
      name: z.string(),
      commands: z.array(z.string()),
      environment: z.record(z.string(), z.string()).optional(),
    });
    const workflow = z
      .object({ clone: z.array(Container), steps: z.array(Container) })
      .parse(parse(body.configs[0]?.data ?? ""));
    const clone = workflow.clone.find(
      (container) => container.name === "clone",
    );
    const checkout = clone?.commands.at(-1)?.split(" ").at(-1) ?? "";
    expect(checkout).toBe(verified);
    // The clone keeps Woodpecker's CI_COMMIT_SHA (the tip it started), so its
    // check admits the pinned commit only through the declared source.
    for (const container of workflow.clone)
      expect(container.environment?.["CI_COMMIT_SHA"]).toBeUndefined();
    const started = { CI_COMMIT_SHA: fixture.pipeline.commit };
    expect(() =>
      assertDeclaredCheckout(checkout, {
        ...started,
        CI_MAINTENANCE_SOURCE: verified,
      }),
    ).not.toThrow();
    expect(() => assertDeclaredCheckout(checkout, started)).toThrow("neither");
    // Every command reports the checked-out commit, not the tip.
    expect(
      workflow.steps.map((step) => step.environment?.["CI_COMMIT_SHA"]),
    ).toEqual(workflow.steps.map(() => verified));
  });
  test("without the source cache a verified source behind the tip is superseded", async () => {
    const { app, changedBase } = harness(false, gate, false, {
      maintenance: true,
    });
    changedBase.mockResolvedValue(verified);
    const response = await app.request(await request(behindTip));
    const body = ConfigResponseSchema.parse(await response.json());
    expect(body.configs.map((config) => config.name)).toEqual([
      ".woodpecker/maintenance-superseded.yaml",
    ]);
  });
});

describe("signed workflow routing", () => {
  const gateImage = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
  test("publishes the signed internal repository identity in every artifact producer", async () => {
    const repoId = 29;
    const { app } = harness(true, gateImage);
    const response = await app.request(
      await request(
        {
          event: "push",
          ref: "refs/heads/main",
          author: "shepherdjerred",
          sender: "shepherdjerred",
          changed_files: [],
          variables: { CI_REPO_ID: "999", CI_REPO_REMOTE_ID: "82" },
        },
        repoId,
      ),
    );
    expect(response.status).toBe(200);
    const result = ConfigResponseSchema.parse(await response.json());
    for (const key of [
      "images",
      "helm-push",
      "sites",
      "scout-site-archives",
      "tofu-archives",
      "delivery-publish",
    ]) {
      const config = result.configs.find(
        (entry) => entry.name === `.woodpecker/${key}.yaml`,
      );
      if (config === undefined) throw new Error(`Missing ${key} producer`);
      const workflow = z
        .object({
          steps: z.array(
            z.object({ environment: z.record(z.string(), z.unknown()) }),
          ),
        })
        .parse(parse(config.data));
      expect(workflow.steps[0]?.environment["CI_REPO_ID"]).toBe(String(repoId));
    }
  });
  test("cleanup failures preserve the full replacement verification graph", async () => {
    const { app, cancelSupersededPr } = harness(true, gateImage);
    cancelSupersededPr.mockRejectedValue(new Error("cleanup failed"));
    const response = await app.request(await request());
    expect(response.status).toBe(200);
    const result = ConfigResponseSchema.parse(await response.json());
    expect(
      result.configs.some((entry) => entry.name.endsWith("/ci-complete.yaml")),
    ).toBe(true);
    expect(cancelSupersededPr).toHaveBeenCalledTimes(1);
  });
  test("ready-for-review runs the full PR graph with PR cache trust and native status contexts", async () => {
    const { app } = harness(true, gateImage);
    const changes = { changed_files: [] };
    const normalResponse = await app.request(await request(changes));
    const normal = ConfigResponseSchema.parse(await normalResponse.json());
    const readyResponse = await app.request(
      await request({
        ...changes,
        event: "pull_request_metadata",
        event_reason: ["ready_for_review"],
        pr_draft: false,
      }),
    );
    const ready = ConfigResponseSchema.parse(await readyResponse.json());
    expect(ready.configs.map((entry) => entry.name)).toEqual(
      normal.configs.map((entry) => entry.name),
    );
    expect(
      ready.configs.some((entry) => entry.name.includes("tofu-validate")),
    ).toBe(true);
    // The browser and Paper lanes left pull requests: even with unknown
    // changed paths (everything selected) neither is emitted.
    for (const lane of ["playwright-e2e", "paper-smoke"]) {
      expect(
        ready.configs.some((entry) => entry.name.includes(lane)),
        lane,
      ).toBe(false);
    }
    const completion = ready.configs.find((entry) =>
      entry.name.endsWith("/ci-complete.yaml"),
    );
    expect(completion?.data).toContain(
      "ci/woodpecker/pull_request_metadata/verify",
    );
    expect(completion?.data).not.toContain("ci/woodpecker/pr/verify");
    const verify = ready.configs.find((entry) =>
      entry.name.endsWith("/verify.yaml"),
    );
    const normalVerify = normal.configs.find((entry) =>
      entry.name.endsWith("/verify.yaml"),
    );
    expect(verify?.data).toBe(normalVerify?.data);
    expect(ready.configs.map((entry) => entry.data).join("\n")).not.toContain(
      "SEAWEEDFS_SITES_ACCESS_KEY_ID",
    );
  });

  test.each([
    { event_reason: ["edited"] },
    { event_reason: ["label_updated"] },
    { event_reason: null },
    { event_reason: ["converted_to_draft"], pr_draft: true },
    { event_reason: ["ready_for_review"], pr_draft: true },
  ])(
    "keeps other metadata from producing merge evidence or a pipeline: %j",
    async (metadata) => {
      const { app, cancelSupersededPr, imageFetcher } = harness(
        true,
        gateImage,
      );
      const response = await app.request(
        await request({ event: "pull_request_metadata", ...metadata }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ configs: [] });
      expect(cancelSupersededPr).not.toHaveBeenCalled();
      expect(imageFetcher).not.toHaveBeenCalled();
    },
  );
  test.each([[false, "ci-ready"]])(
    "routes a signed PR with draft=%s through all required pools",
    async (draft, priority) => {
      const { app } = harness(true, gateImage);
      const response = await app.request(await request({ pr_draft: draft }));
      expect(response.status).toBe(200);
      const result = ConfigResponseSchema.parse(await response.json());
      expect(
        result.configs.find(
          (entry) => entry.name === ".woodpecker/codex-review-gate.yaml",
        ),
      ).toBeUndefined();
      for (const [key, pool] of [
        ["verify", "pr"],
        ["ci-complete", "completion"],
      ] as const) {
        const config = result.configs.find(
          (entry) => entry.name === `.woodpecker/${key}.yaml`,
        );
        expect(config).toBeDefined();
        const workflow: unknown = parse(config?.data ?? "");
        expect(workflow).toMatchObject({
          labels: {
            backend: "kubernetes",
            "ci-pool": pool,
            "kueue.x-k8s.io/priority-class": priority,
          },
        });
      }
    },
  );

  test.each([false, true])(
    "draft preflight remains bounded and credentialless=%s",
    async (credentialless) => {
      const { app, base, cancelSupersededPr } = harness(false, gateImage);
      const identity = credentialless
        ? { author: "renovate[bot]", sender: "renovate[bot]" }
        : {};
      const response = await app.request(
        await request({ ...identity, pr_draft: true, changed_files: [] }),
      );
      const result = ConfigResponseSchema.parse(await response.json());
      expect(result.configs.map((entry) => entry.name)).toEqual([
        ".woodpecker/draft-preflight.yaml",
      ]);
      const config = result.configs[0];
      expect(config?.data).toContain("180s");
      expect(config?.data).toContain("--ignore-scripts");
      expect(config?.data.match(/--filter /gu)).toHaveLength(2);
      expect(config?.data).toContain("@shepherdjerred/monorepo");
      expect(config?.data).toContain("@shepherdjerred/root-scripts");
      expect(config?.data).not.toContain("--production");
      expect(config?.data).not.toContain("TURBO_TOKEN");
      expect(config?.data).not.toContain("GITHUB_REVIEW_TOKEN");
      if (credentialless) {
        expect(config?.data).not.toContain("secrets:");
        expect(config?.data).not.toContain("volumes:");
      }
      // A light-tier, service-free check: the light pool's reserved slots
      // keep it from waiting behind verify for an agent.
      expect(parse(config?.data ?? "")).toMatchObject({
        labels: {
          "ci-pool": "pr-light",
          "kueue.x-k8s.io/priority-class": "ci-draft",
        },
      });
      expect(base).not.toHaveBeenCalled();
      expect(cancelSupersededPr).toHaveBeenCalledTimes(credentialless ? 0 : 1);
    },
  );
});

describe("signed cache trust domain", () => {
  const gateImage = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
  const TRUSTED_KEYS = [
    "GRADLE_BUILD_CACHE_WRITE_PASSWORD",
    "TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED",
  ];
  const PULL_REQUEST_KEYS = [
    "GRADLE_BUILD_CACHE_READ_PASSWORD",
    "TURBO_REMOTE_CACHE_SIGNATURE_KEY_PR",
  ];
  const trusted = { team: "monorepo", user: "ci-main", keys: TRUSTED_KEYS };
  const isolated = {
    team: "monorepo-pull-request",
    user: "ci-pull-request",
    keys: PULL_REQUEST_KEYS,
  };
  const WorkflowSchema = z.object({
    steps: z.array(
      z.object({
        environment: z.record(z.string(), z.string()).default({}),
        backend_options: z.object({
          kubernetes: z.object({
            secrets: z.array(z.object({ key: z.string() })).default([]),
          }),
        }),
      }),
    ),
  });

  /** What the emitted workflow that signs Turbo entries actually holds. */
  function cacheIdentity(configs: { name: string; data: string }[]) {
    const config = configs.find((entry) => entry.data.includes("TURBO_TEAM"));
    if (config === undefined) throw new Error("No remote-cache workflow");
    const workflow = WorkflowSchema.parse(parse(config.data));
    const environment: Record<string, string> = Object.fromEntries(
      workflow.steps.flatMap((step) => Object.entries(step.environment)),
    );
    const keys = new Set(
      workflow.steps.flatMap((step) =>
        step.backend_options.kubernetes.secrets.map((grant) => grant.key),
      ),
    );
    return {
      team: environment["TURBO_TEAM"],
      user: environment["GRADLE_BUILD_CACHE_USERNAME"],
      sccacheUser: environment["SCCACHE_WEBDAV_USERNAME"],
      keys: [...TRUSTED_KEYS, ...PULL_REQUEST_KEYS].filter((key) =>
        keys.has(key),
      ),
      sourceClaims: [
        ...new Set(config.data.match(/woodpecker-source-(?:main|pr)/gu)),
      ],
    };
  }

  const owner = { author: "shepherdjerred", sender: "shepherdjerred" };
  /**
   * Every pipeline shape the extension signs cache credentials for, through
   * `createApp`, so `app.ts` resolving the wrong domain fails here. The source
   * cache is on, so the shared volumes are pinned too: trusted builds share
   * main's source objects; isolated ones keep the `-pr` volume.
   */
  test.each([
    {
      shape: "an owner PR",
      pipeline: owner,
      cache: trusted,
      source: "woodpecker-source-main",
    },
    {
      shape: "an agent-account PR",
      pipeline: { author: "derrej", sender: "derrej" },
      cache: trusted,
      source: "woodpecker-source-main",
    },
    {
      shape: "the agent pushing to an owner PR",
      pipeline: { author: "shepherdjerred", sender: "derrej" },
      cache: trusted,
      source: "woodpecker-source-main",
    },
    {
      shape: "an owner PR marked ready for review",
      pipeline: {
        ...owner,
        event: "pull_request_metadata",
        event_reason: ["ready_for_review"],
        pr_draft: false,
      },
      cache: trusted,
      source: "woodpecker-source-main",
    },
    {
      shape: "Renovate rebasing an owner PR",
      pipeline: { author: "shepherdjerred", sender: "renovate[bot]" },
      cache: isolated,
      source: "woodpecker-source-pr",
    },
    {
      shape: "an approved Renovate PR",
      pipeline: { author: "renovate[bot]", sender: "renovate[bot]" },
      cache: isolated,
      source: "woodpecker-source-pr",
    },
    {
      shape: "an owner App PR",
      pipeline: { author: BOT, sender: BOT },
      cache: isolated,
      source: "woodpecker-source-pr",
    },
    {
      shape: "a push to main by the release App",
      pipeline: {
        event: "push",
        ref: "refs/heads/main",
        refspec: "",
        author: "long-summer-intern[bot]",
        sender: "long-summer-intern[bot]",
      },
      cache: trusted,
      source: "woodpecker-source-main",
    },
  ])(
    "$shape verifies in the $cache.team cache",
    async ({ pipeline, cache, source }) => {
      // Approved, so Renovate receives its full reviewed graph.
      const { app } = harness(true, gateImage, true, {
        performance: {},
      });
      const response = await app.request(
        await request({ ...pipeline, changed_files: [] }),
      );
      expect(response.status).toBe(200);
      const identity = cacheIdentity(
        ConfigResponseSchema.parse(await response.json()).configs,
      );
      expect(identity).toEqual({
        team: cache.team,
        user: cache.user,
        sccacheUser: cache.user,
        keys: cache.keys,
        sourceClaims: [source],
      });
    },
  );

  test.each([
    {
      author: "shepherdjerred",
      cache: trusted,
      source: "woodpecker-source-main",
    },
    {
      author: "long-summer-intern[bot]",
      cache: isolated,
      source: "woodpecker-source-pr",
    },
  ])(
    "a canary benchmark started by $author uses the $cache.team cache",
    async ({ author, cache, source }) => {
      const { app } = harness(false, gateImage, true, { performance: {} });
      const response = await app.request(
        await request({
          event: "manual",
          branch: "ci-canary/cache-trust",
          ref: "refs/heads/ci-canary/cache-trust",
          refspec: "",
          author,
          sender: "",
          variables: {
            CI_BENCHMARK_PROFILE: "verify",
            CI_BENCHMARK_VARIANT: "baseline",
            CI_BENCHMARK_CACHE: "warm",
            CI_BENCHMARK_SOURCE: fixture.pipeline.commit,
            CI_BENCHMARK_FEATURE: "gradle",
          },
        }),
      );
      expect(response.status).toBe(200);
      expect(
        cacheIdentity(
          ConfigResponseSchema.parse(await response.json()).configs,
        ),
      ).toMatchObject({
        team: cache.team,
        user: cache.user,
        keys: cache.keys,
        sourceClaims: [source],
      });
    },
  );
});

const RoutedWorkflowSchema = z.object({
  labels: z.record(z.string(), z.string()),
  steps: z.array(z.object({ commands: z.array(z.string()) })),
});

describe("signed RAM workspace routing", () => {
  const gateImage = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
  test.each([
    [false, "pr"],
    [true, "pr-ram"],
  ])(
    "routes verify's workspace to the RAM pool only when the flag is on (%s)",
    async (ramWorkspace, pool) => {
      const { app } = harness(true, gateImage, false, {
        performance: { ramWorkspace },
      });
      const response = await app.request(await request({ pr_draft: false }));
      expect(response.status).toBe(200);
      const { configs } = ConfigResponseSchema.parse(await response.json());
      const [verify, complete] = ["verify", "ci-complete"].map((key) =>
        RoutedWorkflowSchema.parse(
          parse(
            configs.find((entry) => entry.name === `.woodpecker/${key}.yaml`)
              ?.data ?? "",
          ),
        ),
      );
      expect(verify?.labels["ci-pool"]).toBe(pool);
      expect(
        verify?.steps[0]?.commands[0]?.startsWith("trap 'ci_step_status="),
      ).toBe(ramWorkspace);
      expect(complete?.labels["ci-pool"]).toBe("completion");
    },
  );
});

const EXPECTED_EXTENDED_CONFIGS = [
  ".woodpecker/verify-extended.yaml",
  ".woodpecker/paper-smoke-nightly.yaml",
  ".woodpecker/paper-e2e-nightly.yaml",
  ".woodpecker/paper-full-nightly.yaml",
  ".woodpecker/verify-coverage-nightly.yaml",
  ".woodpecker/verify-browser-coverage-nightly.yaml",
  ".woodpecker/scout-design-audit-nightly.yaml",
  ".woodpecker/playwright-e2e.yaml",
  ".woodpecker/playwright-apps-e2e.yaml",
  ".woodpecker/playwright-media-e2e.yaml",
];

function expectExtendedResources(
  data: string | undefined,
  memory: string,
): void {
  const resources = {
    requests: { cpu: "4", memory: "12Gi" },
    limits: { cpu: "12", memory },
  };
  expect(parse(data ?? "")).toMatchObject({
    steps: [{ backend_options: { kubernetes: { resources } } }],
  });
}

describe("signed extended verification routing", () => {
  const REQUEST = "8f6d3a2e-4c1b-4e7a-9f0d-2b5c6d7e8f90";
  const manual = {
    event: "manual",
    branch: "main",
    ref: "refs/heads/main",
    variables: {
      CI_EXTENDED_REQUEST: REQUEST,
      CI_EXTENDED_SOURCE: fixture.pipeline.commit,
    },
  };
  const gate = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
  const enabled = (cacheEnabled = false) =>
    harness(false, gate, cacheEnabled, { extended: true });

  test("a disabled flag refuses the owner's request before any forge read", async () => {
    const { app, imageFetcher, changedBase } = harness(false, gate);
    const response = await app.request(await request(manual));
    expect(response.status).toBe(403);
    expect(imageFetcher).not.toHaveBeenCalled();
    expect(changedBase).not.toHaveBeenCalled();
  });
  test("hosted automation cannot request the extended tier", async () => {
    const { app, imageFetcher } = enabled();
    const response = await app.request(
      await request({ ...manual, author: "renovate[bot]", sender: "" }),
    );
    expect(response.status).toBe(403);
    expect(imageFetcher).not.toHaveBeenCalled();
  });
  test.each([
    { event: "push" },
    { event: "pull_request" },
    { branch: "ci-canary/extended", ref: "refs/heads/ci-canary/extended" },
    { ref: "refs/pull/1/head" },
    {
      variables: { ...manual.variables, CI_MAINTENANCE_KIND: "release-notes" },
    },
    { variables: { ...manual.variables, CI_BENCHMARK_PROFILE: "verify" } },
    { variables: { ...manual.variables, TOFU_PLATFORM_PLAN: "openai" } },
    { variables: { ...manual.variables, CI_IO_FIXED_CORPUS: "x" } },
    { variables: { ...manual.variables, CI_EXTENDED_SOURCE: "main" } },
    { variables: { ...manual.variables, CI_EXTENDED_SOURCE: "B".repeat(40) } },
    { variables: { ...manual.variables, CI_EXTENDED_REQUEST: "nightly" } },
    { variables: { CI_EXTENDED_REQUEST: REQUEST } },
  ])("refuses a malformed or mixed request %j", async (change) => {
    const { app, imageFetcher } = enabled();
    const response = await app.request(await request({ ...manual, ...change }));
    expect(response.status).toBe(400);
    expect(imageFetcher).not.toHaveBeenCalled();
  });
  test("a request for the tip emits the nightly workflows in the PR pool at draft priority", async () => {
    const { app, base, changedBase, cancelSupersededPr } = enabled();
    const response = await app.request(await request(manual));
    expect(response.status).toBe(200);
    const body = ConfigResponseSchema.parse(await response.json());
    expect(body.configs.map((config) => config.name)).toEqual(
      EXPECTED_EXTENDED_CONFIGS,
    );
    const paper: unknown = parse(body.configs[1]?.data ?? "");
    expect(paper).toMatchObject({
      labels: {
        "ci-pool": "pr",
        "kueue.x-k8s.io/priority-class": "ci-draft",
      },
      concurrency: { limit: 1, group: "paper-smoke-nightly" },
    });
    expect(paper).not.toHaveProperty("depends_on");
    expect(body.configs[1]?.data).not.toContain("TURBO_TOKEN");
    expect(body.configs[1]?.data).toContain("TEST_ENGINE_INGEST_TOKEN");
    const workflow = z
      .object({
        labels: z.record(z.string(), z.string()),
        concurrency: z.object({ limit: z.number(), group: z.string() }),
        depends_on: z.unknown().optional(),
        steps: z.array(
          z.object({
            commands: z.array(z.string()),
            environment: z.record(z.string(), z.string()),
            backend_options: z.object({
              kubernetes: z.object({
                secrets: z.array(
                  z.object({ target: z.object({ env: z.string() }) }),
                ),
              }),
            }),
          }),
        ),
      })
      .parse(parse(body.configs[0]?.data ?? ""));
    expect(workflow.labels).toMatchObject({
      "ci-pool": "pr",
      "kueue.x-k8s.io/priority-class": "ci-draft",
    });
    expect(workflow.concurrency).toEqual({
      limit: 1,
      group: "verify-extended",
    });
    expectExtendedResources(body.configs[0]?.data, "24Gi");
    expect(workflow.depends_on).toBeUndefined();
    const [step] = workflow.steps;
    expect(step?.environment).toMatchObject({
      CI_EXTENDED_REQUEST: REQUEST,
      CI_EXTENDED_SOURCE: fixture.pipeline.commit,
      CI_CHANGED_BASE: "",
      TURBO_TEAM: "monorepo",
      GRADLE_BUILD_CACHE_USERNAME: "ci-main",
      SCCACHE_WEBDAV_USERNAME: "ci-main",
    });
    expect(step?.commands.join("\n")).toContain(
      "run-with-diagnostics.ts verify-extended --",
    );
    expect(step?.commands.join("\n")).toContain(
      "bun --no-install run verify:extended -- --output-logs=errors-only --summarize",
    );
    expect(
      step?.backend_options.kubernetes.secrets
        .map((secret) => secret.target.env)
        .toSorted(),
    ).toEqual([
      "GITHUB_DOWNLOAD_TOKEN",
      "GRADLE_BUILD_CACHE_WRITE_PASSWORD",
      "SCCACHE_WEBDAV_PASSWORD",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
      "TEST_ENGINE_INGEST_TOKEN",
      "TURBO_REMOTE_CACHE_SIGNATURE_KEY",
      "TURBO_TOKEN",
    ]);
    // The tip is the requested source: no verified-main lookup is needed.
    expect(changedBase).not.toHaveBeenCalled();
    expect(base).not.toHaveBeenCalled();
    expect(cancelSupersededPr).not.toHaveBeenCalled();
  });
  const verified = "b".repeat(40);
  const behindTip = {
    ...manual,
    variables: { ...manual.variables, CI_EXTENDED_SOURCE: verified },
  };
  test("a verified source behind the tip is checked out through the main source cache", async () => {
    const { app, changedBase, imageFetcher } = enabled(true);
    changedBase.mockResolvedValue(verified);
    const response = await app.request(await request(behindTip));
    const body = ConfigResponseSchema.parse(await response.json());
    expect(body.configs.map((config) => config.name)).toEqual(
      EXPECTED_EXTENDED_CONFIGS,
    );
    expect(body.configs[1]?.data).toContain(verified);
    expect(body.configs[1]?.data).not.toContain(fixture.pipeline.commit);
    expect(body.configs[0]?.data).toContain("checkout.sh");
    expect(body.configs[0]?.data).toContain(verified);
    expect(body.configs[0]?.data).toContain("woodpecker-source-main");
    expect(body.configs[0]?.data).not.toContain(fixture.pipeline.commit);
    expect(changedBase).toHaveBeenCalledOnce();
    // Images resolve at the pinned commit, not the tip.
    expect(imageFetcher).toHaveBeenCalledWith(expect.any(String), verified);
  });
  test.each([
    ["no longer verified", true, "c".repeat(40)],
    ["without the source cache", false, verified],
  ])(
    "a source behind the tip that is %s emits a superseded receipt instead of running",
    async (_case, cacheEnabled, newestVerified) => {
      const { app, changedBase } = enabled(cacheEnabled);
      changedBase.mockResolvedValue(newestVerified);
      const response = await app.request(await request(behindTip));
      const body = ConfigResponseSchema.parse(await response.json());
      expect(body.configs.map((config) => config.name)).toEqual([
        ".woodpecker/extended-superseded.yaml",
      ]);
      const receipt: unknown = parse(body.configs[0]?.data ?? "");
      expect(receipt).toMatchObject({
        skip_clone: true,
        labels: {
          "ci-pool": "pr",
          "kueue.x-k8s.io/priority-class": "ci-draft",
        },
      });
      expect(body.configs[0]?.data).not.toContain("secrets:");
      expect(body.configs[0]?.data).not.toContain("verify:extended");
    },
  );
  test("performance flags apply to the extended tier like verify", async () => {
    const { app } = harness(false, gate, false, {
      extended: true,
      performance: { scratch: true, miseInstalls: true },
    });
    const response = await app.request(await request(manual));
    const body = ConfigResponseSchema.parse(await response.json());
    const data = body.configs[0]?.data ?? "";
    expectExtendedResources(data, "36Gi");
    expect(data).toContain("ci.sjer.red/ram-scratch: verify-extended-v1");
    expect(data).toContain(
      "woodpecker-mise-installs:/woodpecker/mise-installs",
    );
    expect(data).toContain(
      "MISE_INSTALLS_DIR: /woodpecker/mise-installs/installs",
    );
  });
});

describe("hosted Renovate pipeline authorization", () => {
  const renovate = {
    author: "renovate[bot]",
    sender: "renovate[bot]",
    changed_files: ["package.json", "bun.lock"],
  };

  test("ready metadata preserves the exact-head approval boundary", async () => {
    const { app } = harness(false);
    const response = await app.request(
      await request({
        ...renovate,
        event: "pull_request_metadata",
        event_reason: ["ready_for_review"],
        pr_draft: false,
      }),
    );
    const result = ConfigResponseSchema.parse(await response.json());
    expect(result.configs.map((entry) => entry.name).sort()).toEqual([
      ".woodpecker/semgrep.yaml",
      ".woodpecker/trivy.yaml",
      ".woodpecker/verify.yaml",
    ]);
    expect(result.configs.map((entry) => entry.data).join("\n")).not.toContain(
      "secrets:",
    );
  });

  test("emits only credentialless verification before exact-head approval", async () => {
    const { app, base } = harness(false);
    const response = await app.request(await request(renovate));
    expect(response.status).toBe(200);
    const result = ConfigResponseSchema.parse(await response.json());
    expect(result.configs.map((config) => config.name).sort()).toEqual([
      ".woodpecker/semgrep.yaml",
      ".woodpecker/trivy.yaml",
      ".woodpecker/verify.yaml",
    ]);
    const emitted = result.configs.map((config) => config.data).join("\n");
    expect(emitted).not.toContain("secrets:");
    expect(emitted).not.toContain("TURBO_TOKEN");
    expect(emitted).not.toContain("ci-complete");
    expect(base).not.toHaveBeenCalled();
  });

  test("emits the normal reviewed PR graph after exact-head approval", async () => {
    const { app, base } = harness(true);
    const response = await app.request(await request(renovate));
    expect(response.status).toBe(200);
    const result = ConfigResponseSchema.parse(await response.json());
    expect(result.configs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: ".woodpecker/verify.yaml" }),
        expect.objectContaining({ name: ".woodpecker/ci-complete.yaml" }),
      ]),
    );
    expect(base).toHaveBeenCalled();
  });
});

describe("repository bot dependency proposal authorization", () => {
  const branch = "chore/renovate-bundle-0123456789abcdef";
  const bundle = {
    author: "long-summer-intern[bot]",
    sender: "shepherdjerred",
    branch: "main",
    refspec: `${branch}:main`,
    changed_files: [
      "package.json",
      "bun.lock",
      "packages/toolkit/src/example.ts",
    ],
  };

  test.each([
    {},
    { event: "pull_request_metadata", event_reason: ["ready_for_review"] },
    { refspec: "" },
  ])(
    "keeps an unapproved repo proposal credentialless with %j",
    async (overrides) => {
      const {
        app,
        automationHeadApproved,
        sourceCacheEnabled,
        cancelSupersededPr,
      } = harness(false, TEST_IMAGES.base, true);
      const response = await app.request(
        await request({ ...bundle, ...overrides }),
      );
      const result = ConfigResponseSchema.parse(await response.json());
      expect(response.status).toBe(200);
      expect(automationHeadApproved).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          author: bundle.author,
          commit: fixture.pipeline.commit,
          ref: fixture.pipeline.ref,
        }),
      );
      expect(result.configs.map((entry) => entry.name).sort()).toEqual([
        ".woodpecker/semgrep.yaml",
        ".woodpecker/trivy.yaml",
        ".woodpecker/verify.yaml",
      ]);
      const emitted = result.configs.map((entry) => entry.data).join("\n");
      expect(emitted).not.toMatch(/secrets:|woodpecker-source-|TURBO_TOKEN/u);
      expect(sourceCacheEnabled).not.toHaveBeenCalled();
      expect(cancelSupersededPr).not.toHaveBeenCalled();
    },
  );

  test("normal verification is admitted after review of the same head", async () => {
    const { app, automationHeadApproved } = harness(true);
    const response = await app.request(await request(bundle));
    expect(response.status).toBe(200);
    expect(automationHeadApproved).toHaveBeenCalledOnce();
    expect(await response.json()).toMatchObject({
      configs: expect.arrayContaining([
        expect.objectContaining({ name: ".woodpecker/ci-complete.yaml" }),
      ]),
    });
  });

  test("keeps the credentialless graph when GitHub review state is unavailable", async () => {
    const { app } = harness(new Error("review unavailable"));
    const response = await app.request(await request(bundle));
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    expect(configs.map((entry) => entry.name)).toContain(
      ".woodpecker/verify.yaml",
    );
    expect(configs.map((entry) => entry.name)).not.toContain(
      ".woodpecker/ci-complete.yaml",
    );
    expect(configs.map((entry) => entry.data).join("\n")).not.toContain(
      "secrets:",
    );
  });

  test.each([
    { author: "derrej" },
    { branch, refspec: `chore/regular-bot-pr:${branch}` },
    { refspec: `${branch}-extra:main` },
    { refspec: "chore/renovate-bundle-0123456789ABCDEf:main" },
  ])(
    "does not require proposal approval for unrelated metadata %j",
    async (overrides) => {
      const { app, automationHeadApproved } = harness();
      const response = await app.request(
        await request({ ...bundle, ...overrides }),
      );
      expect(response.status).toBe(200);
      expect(automationHeadApproved).not.toHaveBeenCalled();
    },
  );

  test.each([{ from_fork: true }, { sender: "mallory" }])(
    "rejects the signed proposal before review lookup for %j",
    async (overrides) => {
      const { app, automationHeadApproved } = harness(true);
      const response = await app.request(
        await request({ ...bundle, ...overrides }),
      );
      expect(response.status).toBe(403);
      expect(automationHeadApproved).not.toHaveBeenCalled();
    },
  );
});

test.each(["push", "manual"])(
  "trusted main %s restricts compact checkout to proven workflows",
  async (event) => {
    const { app } = harness(true, TEST_IMAGES.base, true);
    const response = await app.request(
      await request({
        event,
        branch: "main",
        ref: "refs/heads/main",
        refspec: "",
        author: "shepherdjerred",
        sender: "shepherdjerred",
        changed_files: ["bun.lock"],
      }),
    );
    expect(response.status).toBe(200);
    const { configs } = ConfigResponseSchema.parse(await response.json());
    const compact: Record<string, string> = {};
    const full: string[] = [];
    for (const { name, data } of configs) {
      const { clone } = z
        .object({
          clone: z
            .array(
              z.object({
                name: z.string(),
                environment: z.record(z.string(), z.string()).optional(),
              }),
            )
            .optional(),
        })
        .parse(parse(data));
      const env = clone?.find((step) => step.name === "clone")?.environment;
      const mode = env?.["CI_SOURCE_COMPACT"];
      if (mode === undefined) continue;
      const key = name.slice(".woodpecker/".length, -".yaml".length);
      if (mode === "false") full.push(key);
      else compact[key] = mode;
    }
    expect(full).toContain("verify");
    if (event === "manual") {
      expect(compact).toEqual({});
      return;
    }
    expect(full).toEqual(
      expect.arrayContaining(["playwright-e2e", "scout-site-archives"]),
    );
    expect(compact).toEqual({
      "alert-dashboard-sqlite": "true",
      "catalog-reconcile": "true",
      "ci-images-register": "true",
      "delivery-publish": "true",
      "helm-push": "true",
      "image-os-vulnerability-scan": "true",
      images: "train",
      "npm-package-archives": "true",
      "playwright-apps-e2e": "train",
      "playwright-media-e2e": "train",
      "resume-build": "true",
      sites: "train",
      "tofu-archives": "true",
    });
  },
);

test("push main supersession runs best-effort only when enabled", async () => {
  const gate = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"b".repeat(64)}`;
  const pushOverride = {
    event: "push",
    branch: "main",
    ref: "refs/heads/main",
    author: "shepherdjerred",
    sender: "shepherdjerred",
  };
  const disabled = harness(true, gate, false, { supersedeMain: false });
  const disabledRes = await disabled.app.request(await request(pushOverride));
  expect(disabledRes.status).toBe(200);
  expect(disabled.cancelSupersededMain).not.toHaveBeenCalled();

  const enabled = harness(true, gate, false, { supersedeMain: true });
  enabled.cancelSupersededMain.mockRejectedValue(new Error("wp timeout"));
  const enabledRes = await enabled.app.request(await request(pushOverride));
  expect(enabledRes.status).toBe(200);
  expect(enabled.cancelSupersededMain).toHaveBeenCalledTimes(1);
});
