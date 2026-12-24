import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkWorkloadTracing } from "./otel-workload.ts";

const SERVICE = {
  workspace: "packages/example",
  workloadClass: "console",
  cdk8sSource: "resources/example",
} as const;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "otel-workload-"));
});
afterEach(async () => {
  await rm(root, { recursive: true });
});

async function writeService(chart: string, server: string) {
  await Bun.write(
    path.join(
      root,
      "packages/homelab/src/cdk8s/src/resources/example/index.ts",
    ),
    chart,
  );
  await Bun.write(path.join(root, "packages/example/src/server.ts"), server);
}

test.each([
  ["otelEnv", 'const env = { ...otelEnv("example") };'],
  ["telemetryEnv", "const env = { ...telemetryEnv() };"],
])("accepts a traced workload configured with %s", async (_, chart) => {
  await writeService(chart, "createConsoleServer({})");
  expect(await checkWorkloadTracing(root, SERVICE)).toBe("ok");
});

test("reports a workload that is not told where the collector is", async () => {
  await writeService("const env = {};", "createConsoleServer({})");
  expect(await checkWorkloadTracing(root, SERVICE)).toBe("missing-env");
});

test.each([
  ["a comment", "// createConsoleServer({})\nBun.serve({});"],
  ["a block comment", "/* initServerTracing() */ Bun.serve({});"],
  ["a declaration", "export function initServerTracing() {}"],
  [
    "tracing turned off",
    "createConsoleServer({ tracing: { enabled: false } })",
  ],
])("does not count %s as tracing code", async (_, server) => {
  await writeService('const env = { ...otelEnv("example") };', server);
  expect(await checkWorkloadTracing(root, SERVICE)).toBe("missing-init");
});

test.each([
  ["only mentioned in a comment", "// ...otelEnv()"],
  [
    "switched off",
    '...telemetryEnv(), TELEMETRY_ENABLED: EnvValue.fromValue("false")',
  ],
])("reports a collector that is %s", async (_, chart) => {
  await writeService(`const env = {\n${chart}\n};`, "createConsoleServer({})");
  expect(await checkWorkloadTracing(root, SERVICE)).toBe("missing-env");
});

test("checks the process that runs a workspace's code", async () => {
  await writeService(
    'const env = { ...otelEnv("example") };',
    "createConsoleServer({})",
  );
  const module = {
    workspace: "packages/module",
    workloadClass: "hosted-worker",
    runsIn: SERVICE.workspace,
  } as const;
  expect(await checkWorkloadTracing(root, module, [SERVICE, module])).toBe(
    "ok",
  );
  await expect(checkWorkloadTracing(root, module, [module])).rejects.toThrow(
    "runs in unknown packages/example",
  );
});

test("reports a hosted workspace with no CDK8s source", async () => {
  expect(
    await checkWorkloadTracing(root, {
      workspace: "packages/example",
      workloadClass: "hosted-worker",
    }),
  ).toBe("missing-env");
});

test("reports a configured workload with no tracing code", async () => {
  await writeService('const env = { ...otelEnv("example") };', "Bun.serve({})");
  expect(await checkWorkloadTracing(root, SERVICE)).toBe("missing-init");
});
