import path from "node:path";
import { expect, test } from "vitest";
import { IngestBatchSchema } from "../../../packages/storm-stats/src/shared/ingest-events.ts";
import { readConfig } from "../../../packages/alert-dashboard/src/infrastructure/config.ts";
import { BootstrapSchema as AnalyticsBootstrapSchema } from "../../../packages/analytics/src/infrastructure/config.ts";
import { loadTestEngineBootstrap } from "../../../packages/test-engine/src/config.ts";
import { APPLICATION_IMAGE_TARGETS } from "./image-targets.ts";
import { imageSmokeCommand } from "./smoke-app-in-image.ts";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

test("parallel image smoke targets have distinct fixed listener ports", () => {
  const listeners = new Map<string, string>();
  for (const target of APPLICATION_IMAGE_TARGETS) {
    for (const [key, port] of Object.entries(imageSmokeCommand(target).env)) {
      if (port === "0" || !/(?:^|_)PORT$/u.test(key)) continue;
      const name = `${target}.${key}`;
      expect(listeners.get(port), `${name} also binds ${port}`).toBeUndefined();
      listeners.set(port, name);
    }
  }
});

test("alert-dashboard in-image smoke env satisfies the Hub config contract", () => {
  const { env } = imageSmokeCommand("alert-dashboard");
  // The Hub refuses to boot when a required database URL is missing, so the
  // smoke env must satisfy the same contract the production server parses.
  expect(() => readConfig(env)).not.toThrow();
  expect(env["DATABASE_URL"]).toMatch(/^postgres(?:ql)?:\/\//u);
  expect(env["INCIDENTS_DATABASE_URL"]).toMatch(/^postgres(?:ql)?:\/\//u);
  expect(env["SECURITY_DATABASE_URL"]).toMatch(/^postgres(?:ql)?:\/\//u);
});

test("test-engine in-image smoke env satisfies the production bootstrap contract", () => {
  const { env } = imageSmokeCommand("test-engine");
  // Production test-engine exits without DATABASE_URL or an ingest token, so the
  // smoke hands it an unreachable PostgreSQL URL and a dummy token, and probes
  // /healthz only.
  const bootstrap = loadTestEngineBootstrap(env);
  expect(bootstrap.DATABASE_URL).toMatch(/^postgres(?:ql)?:\/\//u);
  expect(bootstrap.TEST_ENGINE_INGEST_TOKEN).not.toBe("");
});

test("analytics in-image smoke env satisfies the production bootstrap contract", () => {
  const { env } = imageSmokeCommand("analytics");
  // Production analytics exits without DATABASE_URL, so the smoke hands it an
  // unreachable PostgreSQL URL and probes /healthz only.
  expect(AnalyticsBootstrapSchema.parse(env).DATABASE_URL).toMatch(
    /^postgres(?:ql)?:\/\//u,
  );
});

function extractProbeScript(target: string): string {
  const { command } = imageSmokeCommand(target);
  const match = /\bbun -e '([^']+)'/u.exec(command);
  if (match?.[1] === undefined) {
    throw new Error(
      `Could not extract ${target} bun -e probe script from smoke command`,
    );
  }
  return match[1];
}

test("alert-dashboard in-image smoke inspects all linked stylesheets for Berkeley Mono", async () => {
  const probeScript = extractProbeScript("alert-dashboard");
  const harness = [
    "const fetched = [];",
    "globalThis.fetch = async (input) => {",
    "  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;",
    "  fetched.push(url);",
    "  if (url === 'http://127.0.0.1:17341/') {",
    '    return new Response(\'<div id="root"></div><link rel="stylesheet" href="/assets/src-uplot.css"><link rel="stylesheet" href="/assets/index-main.css">\', { status: 200 });',
    "  }",
    "  if (url === 'http://127.0.0.1:17341/assets/src-uplot.css') return new Response('.uplot{}', { status: 200 });",
    "  if (url === 'http://127.0.0.1:17341/assets/index-main.css') return new Response('@font-face{src:url(/assets/BerkeleyMono-Regular-abc123.woff2)}', { status: 200 });",
    "  if (url === 'http://127.0.0.1:17341/assets/BerkeleyMono-Regular-abc123.woff2') {",
    "    return new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00]), { status: 200, headers: { 'content-type': 'font/woff2' } });",
    "  }",
    "  throw new Error(`Unexpected smoke fetch URL: ${url}`);",
    "};",
    probeScript,
    "console.log(JSON.stringify(fetched));",
  ].join("\n");

  const child = Bun.spawn(["bun", "-e", harness], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
  expect(JSON.parse(stdout)).toEqual([
    "http://127.0.0.1:17341/",
    "http://127.0.0.1:17341/assets/src-uplot.css",
    "http://127.0.0.1:17341/assets/index-main.css",
    "http://127.0.0.1:17341/assets/BerkeleyMono-Regular-abc123.woff2",
  ]);
});

test("storm-stats in-image smoke ingest payload satisfies IngestBatchSchema", async () => {
  const probeScript = extractProbeScript("storm-stats");
  const harness = [
    "let capturedIngestBody;",
    "globalThis.fetch = async (input, init) => {",
    "  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;",
    "  if (url === 'http://127.0.0.1:17420/healthz') return new Response('ok', { status: 200 });",
    "  if (url === 'http://127.0.0.1:17420/') {",
    '    const res = new Response(\'<div id="root"></div><script src="/assets/main.js"></script>\', { status: 200 });',
    "    Object.defineProperty(res, 'url', { value: url });",
    "    return res;",
    "  }",
    "  if (url === 'http://127.0.0.1:17420/assets/main.js') return new Response('', { status: 200 });",
    "  if (url === 'http://127.0.0.1:17421/api/v1/viewer') return Response.json({ role: 'staff' });",
    "  if (url === 'http://127.0.0.1:17420/api/staff/network') return Response.json({ error: 'Not found' }, { status: 404 });",
    "  if (url === 'http://127.0.0.1:17422/api/v1/ingest') {",
    "    capturedIngestBody = init?.body;",
    "    return Response.json({ acceptedEvents: 1, duplicateEvents: 0, updatedPlayers: 0 });",
    "  }",
    "  throw new Error(`Unexpected smoke fetch URL: ${url}`);",
    "};",
    probeScript,
    "if (typeof capturedIngestBody !== 'string') throw new Error('Expected string ingest body');",
    "console.log(capturedIngestBody);",
  ].join("\n");

  const child = Bun.spawn(["bun", "-e", harness], {
    cwd: path.join(repoRoot, "packages/storm-stats"),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(exitCode, `${stdout}\n${stderr}`).toBe(0);

  const payload: unknown = JSON.parse(stdout);
  const parsed = IngestBatchSchema.parse(payload);
  expect(parsed.schemaVersion).toBe(3);
  expect(parsed.domainSnapshots).toBeNull();
  expect(parsed.serverSnapshot).toBeNull();
  expect(parsed.events).toHaveLength(1);
});
