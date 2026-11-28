import { expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { benchmarkRequest, benchmarkSteps } from "#src/pipeline/benchmark.ts";
import type {
  CacheTrustDomain,
  FormatCacheScope,
} from "#src/pipeline/cache-trust-domain.ts";
import { groupSmallChecks } from "#src/pipeline/group-small-checks.ts";
import { performanceSteps } from "#src/pipeline/performance.ts";
import { cacheSourceSteps } from "#src/pipeline/source-cache.ts";
import { DISABLED_PERFORMANCE } from "#src/performance-config.ts";
import { emitWorkflow } from "#src/pipeline/emit.ts";
import {
  RAM_SCRATCH,
  RAM_SCRATCH_PROFILES,
  ramScratchProfile,
} from "#src/pipeline/ram-scratch.ts";
import { BROWSER_TIER, TURBO_VERIFY_TIER } from "#src/pipeline/tiers.ts";
import { MISE_INSTALLS } from "#src/pipeline/cache.ts";
import { credentiallessHostedAutomationSteps } from "#src/pipeline/steps.ts";
import { PipelineSchema } from "#src/schemas.ts";
import fixture from "./fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import {
  HOSTED_AUTOMATION_AUTHORIZATION,
  OWNER_AUTHORIZATION,
  TEST_IMAGES,
  TEST_IDENTITY,
  testPipelineSteps,
} from "./identity.ts";

const enabled = {
  incremental: true,
  prepared: true,
  formatting: true,
  gradle: true,
  grouping: true,
  copyfile: true,
  scratch: true,
  miseInstalls: true,
  ramWorkspace: true,
};
const helper = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"a".repeat(64)}`;
const backend = (environment?: Readonly<Record<string, string>>) =>
  environment?.["CI_BUN_INSTALL_BACKEND"];
const gib = (value: string) => Number(value.replace(/Gi$/u, ""));
const sourcesToolchain = (commands: readonly string[]) =>
  commands.some((command) => command.includes("ci/scripts/toolchain.sh"));
test("RAM scratch benchmarks stay exclusive to owner manual verify canaries", () => {
  const pipeline = PipelineSchema.parse({
    ...fixture.pipeline,
    event: "manual",
    branch: "ci-canary/ram-scratch",
    ref: "refs/heads/ci-canary/ram-scratch",
    variables: {
      CI_BENCHMARK_PROFILE: "verify",
      CI_BENCHMARK_SOURCE: fixture.pipeline.commit,
      CI_BENCHMARK_VARIANT: "candidate",
      CI_BENCHMARK_CACHE: "cold",
      CI_BENCHMARK_FEATURE: "scratch",
    },
  });
  const request = benchmarkRequest(pipeline, "main", OWNER_AUTHORIZATION);
  if (request === undefined) throw new Error("Missing request");
  expect(() =>
    benchmarkRequest(pipeline, "main", HOSTED_AUTOMATION_AUTHORIZATION),
  ).toThrow();
  expect(() =>
    benchmarkRequest(
      { ...pipeline, event: "pull_request" },
      "main",
      OWNER_AUTHORIZATION,
    ),
  ).toThrow();
  expect(() =>
    benchmarkRequest(
      { ...pipeline, branch: "main", ref: "refs/heads/main" },
      "main",
      OWNER_AUTHORIZATION,
    ),
  ).toThrow();
  expect(() =>
    benchmarkRequest(
      {
        ...pipeline,
        variables: { ...pipeline.variables, CI_BENCHMARK_PROFILE: "browser" },
      },
      "main",
      OWNER_AUTHORIZATION,
    ),
  ).toThrow();
  expect(() =>
    benchmarkSteps(TEST_IMAGES, request, DISABLED_PERFORMANCE, helper),
  ).toThrow();
  const candidate = benchmarkSteps(TEST_IMAGES, request, enabled, helper)[0];
  const baseline = benchmarkSteps(
    TEST_IMAGES,
    { ...request, variant: "baseline" },
    enabled,
    helper,
  )[0];
  if (candidate === undefined || baseline === undefined)
    throw new Error("Missing verify");
  expect(candidate.resources).toEqual(RAM_SCRATCH.resources);
  expect(baseline.resources).toEqual(TURBO_VERIFY_TIER);
  expect(baseline.ramScratch).toBeUndefined();
  const emitted = z
    .object({
      clone: z.array(
        z.object({
          backend_options: z.object({
            kubernetes: z.object({ labels: z.record(z.string(), z.string()) }),
          }),
        }),
      ),
      steps: z.array(
        z.object({
          name: z.string(),
          backend_options: z.object({
            kubernetes: z.object({
              labels: z.record(z.string(), z.string()),
              resources: z.object({
                requests: z.record(z.string(), z.string()),
                limits: z.record(z.string(), z.string()),
              }),
            }),
          }),
        }),
      ),
    })
    .parse(
      parse(
        emitWorkflow(candidate, {
          ...TEST_IDENTITY,
          branch: pipeline.branch,
          event: "manual",
        }),
      ),
    );
  for (const clone of emitted.clone)
    expect(
      clone.backend_options.kubernetes.labels[RAM_SCRATCH.label],
    ).toBeUndefined();
  expect(emitted.steps).toHaveLength(1);
  expect(
    emitted.steps[0]?.backend_options.kubernetes.labels[RAM_SCRATCH.label],
  ).toBe(RAM_SCRATCH.profile);
  expect(
    emitted.steps[0]?.backend_options.kubernetes.resources.requests["memory"],
  ).toBe("20Gi");
  expect(
    emitted.steps[0]?.backend_options.kubernetes.resources.limits["memory"],
  ).toBe("36Gi");
  const scratch = RAM_SCRATCH.volumes.reduce(
    (sum, volume) => sum + gib(volume.size),
    0,
  );
  expect(candidate.resources.memoryRequest).toBe(
    TURBO_VERIFY_TIER.memoryRequest,
  );
  expect(
    gib(candidate.resources.memoryLimit) - gib(TURBO_VERIFY_TIER.memoryLimit),
  ).toBe(scratch);
});
test("shared mise installs mount wherever the toolchain is sourced, only when enabled, never credentialless", () => {
  const steps = groupSmallChecks(testPipelineSteps(), true);
  const mounted = performanceSteps(
    steps,
    { ...DISABLED_PERFORMANCE, miseInstalls: true },
    "main",
    false,
  );
  const containers = mounted.flatMap((step) => [
    step,
    ...(step.orderedSteps ?? []),
  ]);
  const toolchain = containers.filter((container) =>
    sourcesToolchain(container.commands),
  );
  expect(toolchain.length).toBeGreaterThan(10);
  expect(
    toolchain.some((container) =>
      container.commands.some((command) =>
        command.startsWith("MISE_TOOLCHAIN_SCOPE="),
      ),
    ),
  ).toBe(true);
  for (const container of containers) {
    expect(
      container.volumes?.some(
        (volume) => volume.claim === MISE_INSTALLS.claim,
      ) ?? false,
      container.key,
    ).toBe(sourcesToolchain(container.commands));
  }
  const verify = mounted.find((step) => step.key === "verify");
  if (verify === undefined) throw new Error("Missing verify");
  const emitted = z
    .object({
      steps: z.array(
        z.object({ environment: z.record(z.string(), z.string()) }),
      ),
    })
    .parse(parse(emitWorkflow(verify, TEST_IDENTITY)));
  expect(emitted.steps[0]?.environment).toMatchObject({
    MISE_INSTALLS_DIR: "/woodpecker/mise-installs/installs",
    MISE_DOWNLOADS_DIR: "/woodpecker/mise-installs/downloads",
    MISE_SHARED_INSTALL_DIRS: "/opt/mise/installs",
  });
  const plain = performanceSteps(steps, DISABLED_PERFORMANCE, "main", false);
  expect(
    [...plain, ...plain.flatMap((step) => step.orderedSteps ?? [])].some(
      (container) =>
        container.volumes?.some(
          (volume) => volume.claim === MISE_INSTALLS.claim,
        ),
    ),
  ).toBe(false);
  const credentialless = performanceSteps(
    credentiallessHostedAutomationSteps(TEST_IMAGES),
    enabled,
    "pr",
    true,
  );
  for (const step of credentialless)
    expect(step.volumes ?? [], step.key).toEqual([]);
});
test("a profile the admission policy admits is not requested until a later change lists it", () => {
  // The live guard denies a pod carrying a profile ArgoCD has not synced, so
  // the policy ships first; tofu-validate is admitted but no step requests it.
  expect(RAM_SCRATCH_PROFILES["tofu-validate"].profile).toBe("tofu-v1");
  expect(ramScratchProfile("tofu-validate")).toBeUndefined();
  const scratched = performanceSteps(
    testPipelineSteps(),
    enabled,
    "main",
    false,
  );
  expect(
    scratched.find((step) => step.key === "tofu-validate")?.ramScratch,
  ).not.toBe(true);
});
test("ordinary verify and browser execution pods carry their own scratch profile only when enabled", () => {
  const steps = testPipelineSteps();
  const scratched = performanceSteps(steps, enabled, "main", false);
  expect(
    scratched
      .filter((step) => step.ramScratch === true)
      .map((step) => step.key),
  ).toEqual(["verify", "playwright-e2e"]);
  for (const step of scratched.filter((candidate) => candidate.ramScratch)) {
    const profile = ramScratchProfile(step.key);
    if (profile === undefined) throw new Error("Missing scratch profile");
    expect(step.resources).toEqual(profile.resources);
    const tier = step.key === "verify" ? TURBO_VERIFY_TIER : BROWSER_TIER;
    // The limit carries exactly the tmpfs allowance above the lane's tier; the
    // request is the tier's, measured with tmpfs pages included.
    const tmpfs = profile.volumes.reduce(
      (sum, volume) => sum + gib(volume.size),
      0,
    );
    expect(profile.resources.memoryRequest).toBe(tier.memoryRequest);
    expect(gib(profile.resources.memoryLimit) - gib(tier.memoryLimit)).toBe(
      tmpfs,
    );
    expect(profile.resources.cpuRequest).toBe(tier.cpuRequest);
    const labels = z
      .object({
        steps: z.array(
          z.object({
            backend_options: z.object({
              kubernetes: z.object({
                labels: z.record(z.string(), z.string()),
              }),
            }),
          }),
        ),
        clone: z
          .array(
            z.object({
              backend_options: z.object({
                kubernetes: z.object({
                  labels: z.record(z.string(), z.string()),
                }),
              }),
            }),
          )
          .optional(),
      })
      .parse(
        parse(emitWorkflow(step, { ...TEST_IDENTITY, event: "pull_request" })),
      );
    expect(
      labels.steps[0]?.backend_options.kubernetes.labels[profile.label],
    ).toBe(profile.profile);
    for (const clone of labels.clone ?? [])
      expect(
        clone.backend_options.kubernetes.labels[profile.label],
      ).toBeUndefined();
  }
  expect(
    performanceSteps(steps, { ...enabled, scratch: false }, "main", false).some(
      (step) => step.ramScratch === true,
    ),
  ).toBe(false);
  expect(
    performanceSteps(steps, enabled, "main", true).some(
      (step) => step.ramScratch === true,
    ),
  ).toBe(false);
});
test("ordinary lanes and their ordered containers install with Bun copyfile only when enabled", () => {
  const steps = groupSmallChecks(testPipelineSteps(), true);
  const copied = performanceSteps(
    steps,
    { ...DISABLED_PERFORMANCE, copyfile: true },
    "main",
    false,
  );
  for (const key of ["verify", "playwright-e2e"])
    expect(backend(copied.find((step) => step.key === key)?.environment)).toBe(
      "copyfile",
    );
  const ordered = copied.flatMap((step) => step.orderedSteps ?? []);
  expect(ordered.length).toBeGreaterThan(0);
  expect(
    ordered.every((command) => backend(command.environment) === "copyfile"),
  ).toBe(true);
  const plain = performanceSteps(steps, DISABLED_PERFORMANCE, "main", false);
  expect(
    [...plain, ...plain.flatMap((step) => step.orderedSteps ?? [])].some(
      (step) => backend(step.environment) !== undefined,
    ),
  ).toBe(false);
});
test("performance options never grant caches to credentialless work", () => {
  const steps = testPipelineSteps();
  expect(performanceSteps(steps, enabled, "pr", true)).toEqual(steps);
  const cached = cacheSourceSteps(steps, {
    enabled: true,
    credentialless: false,
    trustDomain: "pull-request",
    main: false,
    image: helper,
  });
  const verify = performanceSteps(cached, enabled, "pr", false).find(
    (step) => step.key === "verify",
  );
  expect(verify?.environment?.["CI_FORMAT_CACHE_ROOT"]).toMatch(/\/pr$/u);
  expect(verify?.sourceCache?.prepared?.profile).toBe("verify");
  expect(verify?.sourceCache?.gradle?.image).toBe(TEST_IMAGES.base);
  expect(
    verify?.volumes?.some(
      (volume) => volume.claim === "woodpecker-workspace-seeds",
    ),
  ).toBe(false);
});
test("benchmark requests cannot trigger releases, platform operations, or a moving source", () => {
  const pipeline = PipelineSchema.parse({
    ...fixture.pipeline,
    event: "manual",
    branch: "main",
    ref: "refs/heads/main",
    variables: {
      CI_BENCHMARK_PROFILE: "browser",
      CI_BENCHMARK_SOURCE: fixture.pipeline.commit,
      CI_BENCHMARK_VARIANT: "candidate",
      CI_BENCHMARK_CACHE: "cold",
      CI_BENCHMARK_FEATURE: "prepared",
    },
  });
  const request = benchmarkRequest(pipeline, "main", OWNER_AUTHORIZATION);
  if (request === undefined) throw new Error("Missing request");
  expect(() =>
    benchmarkRequest(pipeline, "main", HOSTED_AUTOMATION_AUTHORIZATION),
  ).toThrow();
  expect(() =>
    benchmarkRequest(
      { ...pipeline, commit: "b".repeat(40) },
      "main",
      OWNER_AUTHORIZATION,
    ),
  ).toThrow();
  expect(() =>
    benchmarkRequest(
      {
        ...pipeline,
        variables: { ...pipeline.variables, CI_MAINTENANCE_KIND: "ci-images" },
      },
      "main",
      OWNER_AUTHORIZATION,
    ),
  ).toThrow();
  expect(() =>
    benchmarkSteps(TEST_IMAGES, request, DISABLED_PERFORMANCE, helper),
  ).toThrow();
  const steps = benchmarkSteps(TEST_IMAGES, request, enabled, helper);
  expect(steps.map((step) => step.key)).toEqual(["playwright-e2e"]);
  expect(steps[0]?.sourceCache?.cold).toBe(true);
  expect(steps[0]?.commands.join("\n")).toContain(
    'export TURBO_CACHE="local:r"',
  );
  expect(steps[0]?.commands.join("\n")).not.toContain("ci-artifact.ts put");
});
test("grouped checks retain separate secrets and both run after an independent check fails", () => {
  const grouped = groupSmallChecks(testPipelineSteps(), true);
  const group = grouped.find((step) => step.key === "small-pr-checks");
  if (group === undefined) throw new Error("Missing grouped checks");
  expect(group.secrets?.map((grant) => grant.env)).toEqual([
    "GITHUB_DOWNLOAD_TOKEN",
  ]);
  expect(group.orderedSteps?.map((step) => step.key)).toEqual([
    "alert-dashboard-sqlite",
    "pr-dryrun",
  ]);
  const emitted = z
    .object({
      steps: z.array(
        z.object({
          name: z.string(),
          when: z.unknown().optional(),
          commands: z.array(z.string()).optional(),
        }),
      ),
    })
    .parse(parse(emitWorkflow(group, TEST_IDENTITY)));
  for (const name of ["pr-dryrun", "alert-dashboard-sqlite"])
    expect(emitted.steps.find((step) => step.name === name)?.when).toEqual([
      { status: ["success", "failure"] },
    ]);
  expect(
    group.orderedSteps
      ?.find((step) => step.key === "alert-dashboard-sqlite")
      ?.secrets?.map((grant) => grant.env),
  ).toEqual(["GITHUB_DOWNLOAD_TOKEN"]);
  expect(
    groupSmallChecks(
      testPipelineSteps().filter((step) => step.key !== "pr-dryrun"),
      true,
    ).some((step) => step.key === "small-pr-checks"),
  ).toBe(false);
});

test("verify benchmarks use the Gradle cache only when warm, in their trust domain", () => {
  const request = {
    profile: "verify",
    variant: "baseline",
    source: "0".repeat(40),
    feature: "gradle",
    main: false,
  } as const;
  const verify = (cache: "cold" | "warm", trustDomain: CacheTrustDomain) =>
    benchmarkSteps(
      TEST_IMAGES,
      { ...request, cache, trustDomain },
      DISABLED_PERFORMANCE,
      helper,
    )[0];
  const passwords = (step: ReturnType<typeof verify>) =>
    (step?.secrets ?? [])
      .map((grant) => grant.env)
      .filter((env) => env.startsWith("GRADLE_BUILD_CACHE_"));
  expect(passwords(verify("warm", "trusted"))).toEqual([
    "GRADLE_BUILD_CACHE_WRITE_PASSWORD",
  ]);
  expect(passwords(verify("warm", "pull-request"))).toEqual([
    "GRADLE_BUILD_CACHE_READ_PASSWORD",
  ]);
  const cold = verify("cold", "trusted");
  expect(passwords(cold)).toEqual([]);
  expect(cold?.environment?.["GRADLE_BUILD_CACHE_URL"]).toBeUndefined();
  expect(cold?.environment?.["SCCACHE_WEBDAV_ENDPOINT"]).toBeUndefined();
});

/** A warm verify benchmark started by hand, as Woodpecker reports one. */
const warmVerifyBenchmark = (branch: string, author: string, feature: string) =>
  benchmarkRequest(
    PipelineSchema.parse({
      ...fixture.pipeline,
      event: "manual",
      branch,
      ref: `refs/heads/${branch}`,
      author,
      sender: "",
      variables: {
        CI_BENCHMARK_PROFILE: "verify",
        CI_BENCHMARK_SOURCE: fixture.pipeline.commit,
        CI_BENCHMARK_VARIANT: "baseline",
        CI_BENCHMARK_CACHE: "warm",
        CI_BENCHMARK_FEATURE: feature,
      },
    }),
    "main",
    OWNER_AUTHORIZATION,
  );
const benchmarkTrustDomain = (branch: string, author: string) =>
  warmVerifyBenchmark(branch, author, "gradle")?.trustDomain;

/** Verify with every performance option on, for one formatter scope. */
const formattedVerify = (format: FormatCacheScope) =>
  performanceSteps(testPipelineSteps(), enabled, format, false).find(
    (step) => step.key === "verify",
  );
const claims = (format: FormatCacheScope) =>
  (formattedVerify(format)?.volumes ?? [])
    .map((volume) => volume.claim)
    .filter((claim) => claim.startsWith("woodpecker-format-"));

test("a trusted proposal mounts no formatter results; main and isolated proposals keep theirs", () => {
  expect(claims("none")).toEqual([]);
  expect(
    formattedVerify("none")?.environment?.["CI_FORMAT_CACHE_ROOT"],
  ).toBeUndefined();
  expect(claims("pr")).toEqual(["woodpecker-format-pr"]);
  expect(claims("main")).toEqual(["woodpecker-format-main"]);
});

test("a formatter benchmark fails on a trusted canary rather than measure nothing", () => {
  expect(() =>
    warmVerifyBenchmark("ci-canary/format", "shepherdjerred", "formatting"),
  ).toThrow("formatter volume");
  expect(
    warmVerifyBenchmark("main", "shepherdjerred", "formatting")?.trustDomain,
  ).toBe("trusted");
  expect(
    warmVerifyBenchmark(
      "ci-canary/format",
      "long-summer-intern[bot]",
      "formatting",
    )?.trustDomain,
  ).toBe("pull-request");
});

test("benchmark requests resolve their cache by the rule pull requests use", () => {
  expect(benchmarkTrustDomain("main", "shepherdjerred")).toBe("trusted");
  expect(benchmarkTrustDomain("main", "long-summer-intern[bot]")).toBe(
    "trusted",
  );
  expect(benchmarkTrustDomain("ci-canary/gradle", "shepherdjerred")).toBe(
    "trusted",
  );
  expect(
    benchmarkTrustDomain("ci-canary/gradle", "long-summer-intern[bot]"),
  ).toBe("pull-request");
});
