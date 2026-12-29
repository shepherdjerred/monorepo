import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import {
  BROWSER_COVERAGE_STEP_KEY,
  COVERAGE_STEP_KEY,
  EXTENDED_STEP_KEY,
  EXTENDED_SUPERSEDED_KEY,
  extendedRequest,
  extendedSourcePipeline,
  extendedSteps,
  extendedSupersededStep,
} from "#src/pipeline/extended.ts";
import { SCOUT_DESIGN_AUDIT_NIGHTLY_KEY } from "#src/pipeline/lanes/scout-design-audit.ts";
import { benchmarkRequest } from "#src/pipeline/benchmark.ts";
import { maintenanceRequest } from "#src/pipeline/maintenance.ts";
import {
  BUN_CACHE,
  BUN_CACHE_CONTROL,
  MISE_INSTALLS,
  TOOL_CACHE,
  UV_CACHE,
} from "#src/pipeline/cache.ts";
import { emitWorkflow } from "#src/pipeline/emit.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { performanceSteps } from "#src/pipeline/performance.ts";
import { RAM_SCRATCH_PROFILES } from "#src/pipeline/ram-scratch.ts";
import { routeSteps } from "#src/pipeline/routing.ts";
import { TURBO_VERIFY_TIER } from "#src/pipeline/tiers.ts";
import { DISABLED_PERFORMANCE } from "#src/performance-config.ts";
import { PipelineSchema } from "#src/schemas.ts";
import fixture from "#test-fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import {
  OWNER_AUTHORIZATION,
  TEST_IDENTITY,
  TEST_IMAGES,
  testPipelineSteps,
} from "#test-identity";

const REQUEST = "8f6d3a2e-4c1b-4e7a-9f0d-2b5c6d7e8f90";
const manual = PipelineSchema.parse({
  ...fixture.pipeline,
  event: "manual",
  branch: "main",
  ref: "refs/heads/main",
  variables: {
    CI_EXTENDED_REQUEST: REQUEST,
    CI_EXTENDED_SOURCE: fixture.pipeline.commit,
  },
});
const parsed = { request: REQUEST, source: fixture.pipeline.commit };

describe("extended verification request", () => {
  test("accepts exactly the owner's exclusive manual request on the default branch", () => {
    expect(extendedRequest(manual, "main", true)).toEqual(parsed);
    expect(
      extendedRequest({ ...manual, variables: {} }, "main", true),
    ).toBeUndefined();
    expect(() => extendedRequest(manual, "main", false)).toThrow("owner");
    expect(() => extendedRequest(manual, "trunk", true)).toThrow();
    for (const event of ["push", "pull_request", "pull_request_metadata"])
      expect(() => extendedRequest({ ...manual, event }, "main", true)).toThrow(
        "exclusive owner manual request",
      );
    expect(() =>
      extendedRequest(
        {
          ...manual,
          branch: "ci-canary/extended",
          ref: "refs/heads/ci-canary/extended",
        },
        "main",
        true,
      ),
    ).toThrow();
    expect(() =>
      extendedRequest({ ...manual, ref: "refs/pull/1/head" }, "main", true),
    ).toThrow();
  });

  test.each([
    { CI_MAINTENANCE_KIND: "release-notes" },
    { CI_MAINTENANCE_SOURCE: fixture.pipeline.commit },
    { CI_BENCHMARK_PROFILE: "verify" },
    { TOFU_PLATFORM_PLAN: "openai" },
    { CI_IO_FIXED_CORPUS: "x" },
  ])("refuses to share a pipeline with %j", (variables) => {
    expect(() =>
      extendedRequest(
        { ...manual, variables: { ...manual.variables, ...variables } },
        "main",
        true,
      ),
    ).toThrow("exclusive");
  });

  test.each([
    { CI_EXTENDED_SOURCE: undefined },
    { CI_EXTENDED_SOURCE: "main" },
    { CI_EXTENDED_SOURCE: "B".repeat(40) },
    { CI_EXTENDED_SOURCE: "b".repeat(39) },
    { CI_EXTENDED_REQUEST: "nightly" },
    { CI_EXTENDED_REQUEST: "" },
  ])("rejects a malformed request value %j", (change) => {
    const variables = Object.fromEntries(
      Object.entries({ ...manual.variables, ...change }).flatMap(
        ([key, value]) => (value === undefined ? [] : [[key, value] as const]),
      ),
    );
    expect(() =>
      extendedRequest({ ...manual, variables }, "main", true),
    ).toThrow();
  });

  test("the benchmark and maintenance routes refuse an extended request in turn", () => {
    expect(() =>
      benchmarkRequest(
        {
          ...manual,
          variables: { ...manual.variables, CI_BENCHMARK_PROFILE: "verify" },
        },
        "main",
        OWNER_AUTHORIZATION,
      ),
    ).toThrow("exclusive");
    expect(() =>
      maintenanceRequest(
        {
          ...manual,
          variables: { ...manual.variables, CI_MAINTENANCE_KIND: "ci-images" },
        },
        "main",
      ),
    ).toThrow("exclusive");
  });

  test("pins the verified source and supersedes any other", () => {
    const verified = "b".repeat(40);
    const behind = {
      ...manual,
      variables: { ...manual.variables, CI_EXTENDED_SOURCE: verified },
    };
    expect(extendedSourcePipeline(behind, verified).commit).toBe(verified);
    expect(extendedSourcePipeline(behind, "c".repeat(40))).toBe(behind);
    expect(extendedSourcePipeline(behind, undefined)).toBe(behind);
    expect(extendedSourcePipeline(manual, verified)).toBe(manual);
    const receipt = extendedSupersededStep(TEST_IMAGES.base);
    expect(receipt.key).toBe(EXTENDED_SUPERSEDED_KEY);
    expect(receipt.skipClone).toBe(true);
    expect(receipt.secrets).toBeUndefined();
    expect(receipt.commands.join("\n")).not.toContain("exit 1");
  });
});

const NIGHTLY_KEYS = [
  EXTENDED_STEP_KEY,
  "paper-smoke-nightly",
  "paper-e2e-nightly",
  "paper-full-nightly",
  COVERAGE_STEP_KEY,
  BROWSER_COVERAGE_STEP_KEY,
  SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
  "playwright-e2e",
  "playwright-apps-e2e",
  "playwright-media-e2e",
];

function extendedFixture(): { steps: CiStep[]; step: CiStep } {
  const steps = extendedSteps(TEST_IMAGES, parsed);
  const step = steps[0];
  if (step === undefined) throw new Error("Missing extended step");
  return { steps, step };
}

const EXTENDED_TIER = {
  ...TURBO_VERIFY_TIER,
  cpuRequest: "4",
  memoryRequest: "12Gi",
};

describe("extended verification step", () => {
  const { steps, step } = extendedFixture();

  test("is one verify-shaped workflow running the extended tier with diagnostics", () => {
    expect(steps.map((candidate) => candidate.key)).toEqual(NIGHTLY_KEYS);
    expect(step.key).toBe(EXTENDED_STEP_KEY);
    expect(step.image).toBe(TEST_IMAGES.base);
    expect(step.dependsOn).toEqual([]);
    expect(step.timeoutMinutes).toBe(90);
    expect(step.resources).toEqual(EXTENDED_TIER);
    expect(step.concurrency).toEqual({ limit: 1, group: "verify-extended" });
    expect(step.skipClone).toBeUndefined();
    expect(step.services).toBeUndefined();
    expect(step.commands[0]).toBe(". ci/scripts/toolchain.sh");
    expect(step.commands).toHaveLength(2);
    expect(step.commands[1]).toContain(
      "run-with-diagnostics.ts verify-extended --",
    );
    for (const command of [
      "ci/scripts/bun-install.sh --frozen-lockfile",
      'export TURBO_CACHE="remote:rw"',
      "bun --no-install run verify:extended -- --output-logs=errors-only --summarize",
    ])
      expect(step.commands[1]).toContain(command);
    expect(step.commands.join("\n")).not.toContain("write-ci-handoff");
    expect(step.commands.join("\n")).not.toContain("run verify --");
    expect(step.environment).toMatchObject({
      TURBO_API: "https://ci-cache.tailnet-1a49.ts.net",
      TURBO_TEAM: "monorepo",
      GRADLE_BUILD_CACHE_URL: "https://ci-cache.tailnet-1a49.ts.net/cache/",
      GRADLE_BUILD_CACHE_USERNAME: "ci-main",
      RUSTC_WRAPPER: "sccache",
      CARGO_INCREMENTAL: "0",
      SCCACHE_WEBDAV_ENDPOINT: "https://ci-cache.tailnet-1a49.ts.net/sccache/",
      SCCACHE_WEBDAV_USERNAME: "ci-main",
      TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
      CI_CHANGED_BASE: "",
      CI_COLLECT_COVERAGE: "1",
      CI_EXTENDED_REQUEST: REQUEST,
      CI_EXTENDED_SOURCE: fixture.pipeline.commit,
    });
  });

  test("holds verify's trusted identities and nothing that publishes or deploys", () => {
    expect(step.secrets?.map((grant) => grant.env).toSorted()).toEqual([
      "GITHUB_DOWNLOAD_TOKEN",
      "GRADLE_BUILD_CACHE_WRITE_PASSWORD",
      "SCCACHE_WEBDAV_PASSWORD",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
      "TEST_ENGINE_INGEST_TOKEN",
      "TURBO_REMOTE_CACHE_SIGNATURE_KEY",
      "TURBO_TOKEN",
    ]);
    expect(
      step.secrets?.find(
        (grant) => grant.env === "TURBO_REMOTE_CACHE_SIGNATURE_KEY",
      )?.key,
    ).toBe("TURBO_REMOTE_CACHE_SIGNATURE_KEY_TRUSTED");
    const verify = testPipelineSteps().find(
      (candidate) => candidate.key === "verify",
    );
    // The same base grants as verify before its trust domain is signed.
    expect(
      step.secrets
        ?.filter(
          (grant) =>
            !grant.env.startsWith("TURBO_REMOTE_CACHE_SIGNATURE_KEY") &&
            !grant.env.startsWith("GRADLE_BUILD_CACHE_") &&
            !grant.env.startsWith("SCCACHE_WEBDAV_"),
        )
        .toSorted((a, b) => a.env.localeCompare(b.env)),
    ).toEqual(verify?.secrets?.toSorted((a, b) => a.env.localeCompare(b.env)));
  });

  test("mounts the shared download and toolchain caches like verify", () => {
    const claims = step.volumes?.map((volume) => volume.claim) ?? [];
    for (const volume of [BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE, TOOL_CACHE])
      expect(claims).toContain(volume.claim);
    expect(claims).not.toContain(MISE_INSTALLS.claim);
    expect(claims).not.toContain("woodpecker-workspace-seeds");
    expect(claims).not.toContain("woodpecker-workspace-golden");
  });

  test("takes the extended scratch profile and shared mise installs under their flags", () => {
    const [plain] = performanceSteps(steps, DISABLED_PERFORMANCE, false);
    expect(plain?.ramScratch).toBeUndefined();
    expect(plain?.resources).toEqual(EXTENDED_TIER);
    const [tuned] = performanceSteps(
      steps,
      { ...DISABLED_PERFORMANCE, scratch: true, miseInstalls: true },
      false,
    );
    const profile = RAM_SCRATCH_PROFILES["verify-extended"];
    expect(profile).toEqual({
      ...RAM_SCRATCH_PROFILES.verify,
      stepKey: "verify-extended",
      profile: "verify-extended-v1",
    });
    expect(tuned?.ramScratch).toBe(true);
    expect(tuned?.resources).toEqual({
      ...EXTENDED_TIER,
      memoryLimit: profile.resources.memoryLimit,
    });
    expect(tuned?.volumes?.map((volume) => volume.claim)).toContain(
      MISE_INSTALLS.claim,
    );
    // The lane shares no prepared seed or Gradle seed: those are keyed to verify.
    expect(tuned?.sourceCache).toBeUndefined();
    const keyValues = z.record(z.string(), z.string());
    const emitted = z
      .object({
        steps: z.array(
          z.object({
            backend_options: z.object({
              kubernetes: z.object({
                labels: keyValues,
                resources: z.object({
                  requests: keyValues,
                  limits: keyValues,
                }),
              }),
            }),
          }),
        ),
      })
      .parse(
        parse(
          emitWorkflow(tuned ?? step, { ...TEST_IDENTITY, event: "manual" }),
        ),
      );
    expect(emitted.steps[0]?.backend_options.kubernetes.labels).toMatchObject({
      "ci.sjer.red/ram-scratch": "verify-extended-v1",
      "ci.sjer.red/step-key": "verify-extended",
    });
    expect(
      emitted.steps[0]?.backend_options.kubernetes.resources,
    ).toMatchObject({
      requests: { cpu: "4", memory: "12Gi" },
      limits: { cpu: "12", memory: "36Gi" },
    });
  });
});

describe("extended verification routing", () => {
  const { steps, step } = extendedFixture();

  test("leaves four general PR slots free while running all ten nightly workflows", () => {
    const totals = new Map<string, number>();
    const routed = routeSteps(steps, {
      event: "manual",
      branch: "main",
      defaultBranch: "main",
      draft: false,
      extended: true,
    });
    expect(routed).toHaveLength(10);
    for (const workflow of routed) {
      const group = workflow.concurrency?.group;
      if (group === undefined)
        throw new Error(`Missing group for ${workflow.key}`);
      const emitted: unknown = parse(
        emitWorkflow(workflow, {
          ...TEST_IDENTITY,
          event: "manual",
        }),
      );
      expect(emitted).toMatchObject({
        concurrency: { group, limit: 1 },
        labels: {
          "ci-pool": "pr",
          "kueue.x-k8s.io/priority-class": "ci-draft",
        },
      });
      expect(emitted).not.toHaveProperty("depends_on");
      totals.set(group, (totals.get(group) ?? 0) + workflow.timeoutMinutes);
    }
    expect(Object.fromEntries(totals)).toEqual({
      "paper-e2e-nightly": 210,
      "paper-smoke-nightly": 220,
      "scout-design-audit-nightly": 120,
      "verify-extended": 195,
    });
  });

  test("routes to the PR pool at the lowest priority on the default branch", () => {
    const [routed] = routeSteps(steps, {
      event: "manual",
      branch: "main",
      defaultBranch: "main",
      draft: false,
      extended: true,
    });
    expect(routed?.agentLabels).toEqual({
      "ci-pool": "pr",
      "kueue.x-k8s.io/priority-class": "ci-draft",
    });
    const emitted: unknown = parse(
      emitWorkflow(routed ?? step, { ...TEST_IDENTITY, event: "manual" }),
    );
    expect(emitted).toMatchObject({
      labels: {
        backend: "kubernetes",
        "ci-pool": "pr",
        "kueue.x-k8s.io/priority-class": "ci-draft",
      },
      concurrency: { limit: 1, group: "verify-extended" },
    });
  });

  test("adds the Paper smoke as an independent second workflow without verify's identities", () => {
    const paper = steps[1];
    if (paper === undefined) throw new Error("Missing Paper smoke step");
    expect(paper.dependsOn).toEqual([]);
    expect(paper.concurrency).toEqual({
      limit: 1,
      group: "paper-smoke-nightly",
    });
    expect(paper.events).toBeUndefined();
    expect(paper.changed).toBeUndefined();
    expect(paper.services?.map((service) => service.name)).toEqual([
      "paper",
      "storm-brain",
    ]);
    // Distinct concurrency groups: neither workflow queues behind the other.
    expect(paper.concurrency?.group).not.toBe(step.concurrency?.group);
    // It holds download, diagnostics handoff, and Test Engine ingest grants —
    // none of verify's Turbo/Gradle/sccache cache write identities.
    expect(paper.secrets?.map((grant) => grant.env).toSorted()).toEqual([
      "GITHUB_DOWNLOAD_TOKEN",
      "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
      "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
      "TEST_ENGINE_INGEST_TOKEN",
    ]);
    expect(Object.keys(paper.environment ?? {})).not.toContain("TURBO_TOKEN");
    const claims = paper.volumes?.map((volume) => volume.claim) ?? [];
    expect(claims).toContain(BUN_CACHE.claim);
    const emitted: unknown = parse(
      emitWorkflow(paper, { ...TEST_IDENTITY, event: "manual" }),
    );
    expect(emitted).toMatchObject({
      concurrency: { limit: 1, group: "paper-smoke-nightly" },
    });
  });

  test("is not part of the selected graph", () => {
    const selected = testPipelineSteps().map((candidate) => candidate.key);
    expect(selected).not.toContain(EXTENDED_STEP_KEY);
    expect(selected).not.toContain(COVERAGE_STEP_KEY);
    expect(selected).not.toContain(BROWSER_COVERAGE_STEP_KEY);
    expect(selected.filter((key) => key.startsWith("paper-"))).toEqual([]);
    expect(selected).not.toContain(SCOUT_DESIGN_AUDIT_NIGHTLY_KEY);
  });
});

describe("nightly Paper trial", () => {
  const steps = extendedSteps(TEST_IMAGES, parsed);
  const suite = (key: string) => {
    const found = steps.find((candidate) => candidate.key === key);
    if (found === undefined) throw new Error(`Missing ${key}`);
    return found;
  };

  test.each([
    { key: "paper-e2e-nightly", script: "test:e2e", deadline: "60" },
    { key: "paper-full-nightly", script: "test:full", deadline: "120" },
  ])(
    "$key reports its results without failing the night",
    ({ key, script, deadline }) => {
      const step = suite(key);
      expect(step.allowFailure).toBe(true);
      expect(step.concurrency).toEqual({
        limit: 1,
        group: "paper-e2e-nightly",
      });
      expect(step.dependsOn).toEqual([]);
      const command = step.commands.join("\n");
      expect(command).toContain(`run-with-diagnostics.ts ${key} --`);
      expect(command).toContain(
        `bun --no-install run --cwd packages/the-storm ${script} ||`,
      );
      // The suite stops before the step does, so its results still upload.
      expect(step.environment).toMatchObject({
        STORM_E2E_DEADLINE_MINUTES: deadline,
      });
      expect(step.timeoutMinutes).toBeGreaterThan(Number(deadline) + 10);
      expect(
        parse(emitWorkflow(step, { ...TEST_IDENTITY, event: "manual" })),
      ).toMatchObject({ steps: [{ name: key, failure: "ignore" }] });
    },
  );

  test("the smoke still fails the night", () => {
    expect(suite("paper-smoke-nightly").allowFailure).toBeUndefined();
  });

  test("the all-module suite gets the full profile's server", () => {
    const step = suite("paper-full-nightly");
    expect(step.environment).toMatchObject({
      STORM_E2E_FULL: "1",
      STORM_E2E_QUERY_PORT: "25565",
    });
    const paper = step.services?.find(({ name }) => name === "paper");
    expect(paper?.environment).toMatchObject({
      MEMORY: "8G",
      ENABLE_QUERY: "true",
      DISCORD_BOT_TOKEN: "invalid-storm-fixture-token",
    });
    expect(paper?.resources.memoryLimit).toBe("10Gi");
    expect(suite("paper-e2e-nightly").environment).toMatchObject({
      STORM_E2E_FULL: "0",
    });
  });
});

describe("nightly browser suites", () => {
  test.each([
    ["playwright-e2e", "primary"],
    ["playwright-apps-e2e", "apps"],
    ["playwright-media-e2e", "media"],
  ])("%s runs all of its %s partition", (key, partition) => {
    const suite = extendedSteps(TEST_IMAGES, parsed).find(
      (candidate) => candidate.key === key,
    );
    const script = suite?.commands.join("\n") ?? "";
    expect(script).toContain(`--partition ${partition}`);
    // An empty base selects every suite rather than the affected ones.
    expect(suite?.environment).toMatchObject({ CI_CHANGED_BASE: "" });
    // Only main's own run may supply the bundles `sites` ships.
    expect(script).not.toContain("ci-artifact.ts put");
    expect(suite?.dependsOn).toEqual([]);
    expect(suite?.concurrency).toEqual({
      limit: 1,
      group:
        key === "playwright-e2e" ? "verify-extended" : "paper-smoke-nightly",
    });
  });
});

describe("nightly coverage steps", () => {
  test("adds the nightly coverage workflow without running on PRs or main pushes", () => {
    const steps = extendedSteps(TEST_IMAGES, parsed);
    const coverage = steps.find(({ key }) => key === COVERAGE_STEP_KEY);
    if (coverage === undefined) throw new Error("Missing coverage step");
    expect(coverage.key).toBe(COVERAGE_STEP_KEY);
    expect(coverage.resources).toEqual(TURBO_VERIFY_TIER);
    expect(coverage.dependsOn).toEqual([]);
    expect(coverage.concurrency).toEqual({
      limit: 1,
      group: "paper-smoke-nightly",
    });
    expect(coverage.commands[1]).toContain(
      `run-with-diagnostics.ts ${COVERAGE_STEP_KEY} --`,
    );
    expect(coverage.commands[1]).toContain(
      "bun --no-install run verify:coverage -- --output-logs=errors-only --summarize",
    );
    expect(coverage.environment).toMatchObject({
      CI_COLLECT_COVERAGE: "1",
      CI_CHANGED_BASE: "",
      CI_EXTENDED_REQUEST: REQUEST,
      CI_EXTENDED_SOURCE: fixture.pipeline.commit,
    });

    const browserCoverage = steps.find(
      ({ key }) => key === BROWSER_COVERAGE_STEP_KEY,
    );
    if (browserCoverage === undefined)
      throw new Error("Missing browser coverage step");
    expect(browserCoverage.key).toBe(BROWSER_COVERAGE_STEP_KEY);
    expect(browserCoverage.image).toBe(TEST_IMAGES.playwright);
    expect(browserCoverage.dependsOn).toEqual([]);
    expect(browserCoverage.concurrency).toEqual({
      limit: 1,
      group: "verify-extended",
    });
    expect(browserCoverage.commands[1]).toContain(
      `run-with-diagnostics.ts ${BROWSER_COVERAGE_STEP_KEY} --`,
    );
    expect(browserCoverage.commands[1]).toContain(
      "bun --no-install scripts/verify-browser-coverage.ts --output-logs=errors-only --summarize",
    );
    expect(browserCoverage.environment).toMatchObject({
      CI_COLLECT_COVERAGE: "1",
      CI_PLAYWRIGHT_IMAGE: TEST_IMAGES.playwright,
      CI_CHANGED_BASE: "",
      CI_EXTENDED_REQUEST: REQUEST,
      CI_EXTENDED_SOURCE: fixture.pipeline.commit,
    });
  });
});
