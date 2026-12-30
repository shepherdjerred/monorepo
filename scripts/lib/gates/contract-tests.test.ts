import { expect, test } from "vitest";
import {
  CHART_TESTS,
  contractFix,
  contractRuns,
  contractTestsFor,
  SELECTOR_TESTS,
} from "./contract-tests.ts";

const cdk = "packages/homelab/src/cdk8s";
const snapshot = "src/testing/first-party-snapshots.test.ts";
const rendered = `${cdk}/${snapshot}`;

test("checks the AI guard when reviewed provider paths change", () => {
  const guard = "scripts/checks/check-ai-architecture";
  const check = `${guard}.test.ts`;
  const wiring = "scripts/checks/ai/provider-credential-wiring.ts";
  for (const file of [
    check,
    `${guard}.ts`,
    wiring,
    "scripts/checks/ai/provider-endpoint-paths.ts",
  ]) {
    expect(contractTestsFor([file]), file).toEqual([check]);
  }
  expect(contractTestsFor([wiring, check])).toEqual([check]);
  expect(contractTestsFor(["scripts/checks/ai/other.ts"])).toEqual([]);
});

test("checks only the cluster inventory for monitoring resource definitions", () => {
  const root = `${cdk}/src/resources/monitoring`;
  const inventory = `${cdk}/src/cluster-baseline.test.ts`;
  const registry = `${root}/monitoring/prometheus.ts`;
  for (const file of [
    registry,
    `${root}/monitoring/external-account-rules.ts`,
    `${root}/observability-scrapers.ts`,
  ]) {
    expect(contractTestsFor([file]), file).toEqual([inventory]);
  }
  const rules = `${root}/monitoring/rules/consoles/first-party-consoles`;
  expect(
    contractTestsFor([
      `${rules}.ts`,
      `${rules}.promql.test.ts`,
      `${root}/observability-scrapers.test.ts`,
      `${root}/monitoring/prometheus.test.ts`,
      `${root}/scripts/nvme_metrics.py`,
      `${root}/smartmon-metrics.ts`,
      `${root}/service-probes-chart.ts`,
    ]),
  ).toEqual([]);
  const selected = contractTestsFor([registry, `${cdk}/src/setup-charts.ts`]);
  expect(selected).toEqual([...CHART_TESTS]);
  expect([...contractRuns(selected)]).toMatchObject([
    { cwd: cdk, files: selected },
  ]);
});

test("checks each sampled workload and its shared renderers", () => {
  for (const input of [
    "resources/tracker/index.ts",
    "resources/alert-dashboard/index.ts",
    "resources/alert-dashboard/sqlite-import.ts",
    "resources/merge/hub.ts",
    "resources/torrents/sonarr.ts",
    "cdk8s-charts/media/media.ts",
    "misc/first-party/web-service.ts",
    "misc/third-party/linuxserver-app.ts",
    "misc/network-policies.ts",
    "testing/fixtures/first-party-snapshots/tracker.yaml",
    "testing/fixtures/first-party-snapshots/sonarr.application.yaml",
  ]) {
    expect(contractTestsFor([`${cdk}/src/${input}`]), input).toEqual([
      rendered,
    ]);
  }
  expect(contractTestsFor([rendered])).toEqual([rendered]);
  expect(
    contractTestsFor([
      `${cdk}/src/resources/tracker/index.test.ts`,
      `${cdk}/src/resources/torrents/radarr.ts`,
      `${cdk}/src/misc/first-party/worker.ts`,
      `${cdk}/src/versions.ts`,
    ]),
  ).toEqual([]);
});

test("runs the rendered snapshots once alongside Argo inventory checks", () => {
  const app = `${cdk}/src/resources/argo-applications/observability/alert-dashboard.ts`;
  expect(contractTestsFor([app])).toEqual([...CHART_TESTS, rendered]);
  const selected = contractTestsFor([
    app,
    `${cdk}/src/resources/alert-dashboard/index.ts`,
    `${cdk}/src/resources/tracker/index.ts`,
  ]);
  expect(selected).toEqual([...CHART_TESTS, rendered]);
  expect([...contractRuns(selected)]).toMatchObject([
    { cwd: cdk, files: selected },
  ]);
  expect(contractFix(rendered)).toBe(`cd ${cdk} && bun run test ${snapshot}`);
});

const imageInputs = "ci/scripts/images/application-image-inputs.test.ts";
test("checks Dockerfile pins and smoke inputs once across overlapping edits", () => {
  const config = "scripts/renovate-config.test.ts";
  const media = "packages/media/Dockerfile";
  expect(contractTestsFor([media])).toEqual([
    ...SELECTOR_TESTS,
    config,
    imageInputs,
  ]);
  expect(contractTestsFor(["ci/application-image-smoke.Dockerfile"])).toEqual([
    ...SELECTOR_TESTS,
    imageInputs,
  ]);
  for (const image of [
    "ci/ci-image/Dockerfile",
    "ci/ci-playwright/Dockerfile",
  ]) {
    expect(contractTestsFor([image])).toEqual([...SELECTOR_TESTS, config]);
  }
  expect(contractTestsFor([imageInputs])).toEqual([imageInputs]);
  const selected = contractTestsFor([
    media,
    "packages/mail/Dockerfile",
    "ci/scripts/images/smoke-app-in-image.ts",
    "renovate.json",
    config,
    imageInputs,
  ]);
  const runs = [...contractRuns(selected)];
  expect(runs).toHaveLength(1);
  expect(runs[0]?.files).toEqual(selected);
  expect(new Set(selected).size).toBe(selected.length);
  expect(runs[0]?.args).toContain(
    "--exclude=checks/deps/renovate-config.test.ts",
  );
  expect(
    contractTestsFor([
      "packages/media/src/client/main.tsx",
      "packages/media/Dockerfile.md",
    ]),
  ).toEqual([]);
});

test("checks the Dockerfiles used as live negative fixtures once", () => {
  const guard = "ci/scripts/images/guards/dockerfile-workspace-closure.test.ts";
  const finance = "packages/finance/Dockerfile";
  for (const file of [
    finance,
    "packages/mailbox/Dockerfile",
    "packages/temporal/Dockerfile",
    "ci/scripts/images/guards/dockerfile-stage-entrypoints.ts",
    "scripts/checks/ci/aot-type-imports.ts",
    guard,
  ])
    expect(contractTestsFor([file]), file).toContain(guard);
  const picked = contractTestsFor([
    finance,
    "packages/charts/Dockerfile",
    guard,
  ]);
  expect(picked.filter((file) => file === guard)).toEqual([guard]);
  expect([...contractRuns(picked)]).toMatchObject([
    { cwd: "scripts", files: picked },
  ]);
  for (const file of [
    "packages/media/Dockerfile",
    "packages/finance/Dockerfile.md",
    "packages/finance/src/index.ts",
  ])
    expect(contractTestsFor([file]), file).not.toContain(guard);
});

test("checks the image smoke table against its registration reader", () => {
  const smoke = "ci/scripts/images/smoke-app-in-image.ts";
  const reader = "scripts/checks/service-registration/inputs.ts";
  const registration = "scripts/checks/service-registration.test.ts";
  expect(contractTestsFor([smoke])).toEqual([registration, imageInputs]);
  for (const file of [reader, registration])
    expect(contractTestsFor([file])).toEqual([registration]);
  expect(contractTestsFor([smoke, reader, registration, "Dockerfile"])).toEqual(
    [...SELECTOR_TESTS, registration, imageInputs],
  );
  expect(
    contractTestsFor(["ci/scripts/images/smoke-app-in-image.test.ts"]),
  ).toEqual([]);
  expect(contractFix(registration)).toBe(
    "cd scripts && bun --no-install --bun vitest --config ../vitest.config.ts run checks/service-registration.test.ts",
  );
});
