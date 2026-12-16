import path from "node:path";
import { expect, test } from "vitest";
import { IngestBatchSchema } from "../../../packages/storm-stats/src/shared/ingest-events.ts";
import { readConfig } from "../../../packages/alert-dashboard/src/infrastructure/config.ts";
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
  expect(env["SECURITY_DATABASE_URL"]).toMatch(/^postgres(?:ql)?:\/\//u);
});

function extractStormStatsProbeScript(): string {
  const { command } = imageSmokeCommand("storm-stats");
  const match = /\bbun -e '([^']+)'/u.exec(command);
  if (match?.[1] === undefined) {
    throw new Error(
      "Could not extract storm-stats bun -e probe script from smoke command",
    );
  }
  return match[1];
}

test("storm-stats in-image smoke ingest payload satisfies IngestBatchSchema", async () => {
  const probeScript = extractStormStatsProbeScript();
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
