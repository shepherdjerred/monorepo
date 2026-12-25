import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkTraceEntryPoints } from "./gate-otel.ts";

const SERVICE = "packages/example/src/index.ts";
const WORKER = "packages/example/src/worker.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "trace-entry-points-"));
});
afterEach(async () => {
  await rm(root, { recursive: true });
});

async function write(files: Readonly<Record<string, string>>) {
  for (const [file, text] of Object.entries(files))
    await Bun.write(path.join(root, file), text);
}

const DOCKERFILE = {
  "packages/example/Dockerfile":
    'HEALTHCHECK \\\n  CMD ["bun", "src/health.ts"]\nCMD ["bun", "src/index.ts"]\n',
};
const TRACED_APP = {
  [SERVICE]: 'await import("./server.ts");',
  "packages/example/src/server.ts": 'import { app } from "./app.ts"; app();',
  "packages/example/src/app.ts":
    "export const app = () => createConsoleServer({});",
};

test("follows static and dynamic imports to the code that starts tracing", async () => {
  await write({ ...DOCKERFILE, ...TRACED_APP });
  expect(
    await checkTraceEntryPoints(root, new Map([["example", SERVICE]])),
  ).toEqual({ misnamed: [], untraced: [] });
});

test("reports a worker that starts no tracing beside a server that does", async () => {
  await write({ ...DOCKERFILE, ...TRACED_APP, [WORKER]: "await poll();" });
  expect(
    await checkTraceEntryPoints(
      root,
      new Map([
        ["example", SERVICE],
        ["example src/worker.ts", WORKER],
      ]),
    ),
  ).toEqual({ misnamed: [], untraced: [WORKER] });
});

test("reports an entry point whose tracing is turned off", async () => {
  await write({
    ...DOCKERFILE,
    [SERVICE]: "createConsoleServer({ tracing: { enabled: false } });",
  });
  expect(
    await checkTraceEntryPoints(root, new Map([["example", SERVICE]])),
  ).toEqual({ misnamed: [], untraced: [SERVICE] });
});

test("reports a file the container does not run", async () => {
  await write({
    ...DOCKERFILE,
    ...TRACED_APP,
    [WORKER]: "initServerTracing({});",
  });
  expect(
    await checkTraceEntryPoints(
      root,
      new Map([
        ["example", WORKER],
        ["example src/other.ts", SERVICE],
        ["gone", "packages/example/src/gone.ts"],
      ]),
    ),
  ).toEqual({
    misnamed: [
      `example does not run ${WORKER}`,
      `example src/other.ts does not run ${SERVICE}`,
      "gone names packages/example/src/gone.ts, which does not exist",
    ],
    untraced: [],
  });
});

test.each([
  ["the OpenTelemetry crates", "use opentelemetry_otlp::SpanExporter;"],
  ["its own exporter", "OtlpTraceExporter::from_config(&config)?;"],
  ["otel-rust", 'let tracer = HttpTracer::from_env("native", Sampler::ALL);'],
])("reads a Rust service that traces with %s", async (_, telemetry) => {
  const main = "packages/native/src/main.rs";
  const entries = new Map([["native", main]]);
  await write({
    "packages/native/Dockerfile": 'CMD ["/usr/local/bin/native"]\n',
    [main]: `// ${telemetry}\nuse otel_rust::{HttpTracer, Sampler};\nfn main() {}`,
  });
  expect(await checkTraceEntryPoints(root, entries)).toEqual({
    misnamed: [],
    untraced: [main],
  });
  await write({ "packages/native/src/telemetry.rs": telemetry });
  expect(await checkTraceEntryPoints(root, entries)).toEqual({
    misnamed: [],
    untraced: [],
  });
});

test("reports a container with no Dockerfile as not running the source", async () => {
  await write({
    [SERVICE]: "createConsoleServer({});",
  });
  expect(
    await checkTraceEntryPoints(root, new Map([["example", SERVICE]])),
  ).toEqual({
    misnamed: [`example does not run ${SERVICE}`],
    untraced: [],
  });
});

test("matches a Bun compiled binary to the entry point built into it", async () => {
  await write({
    "packages/example/Dockerfile": [
      "RUN cd packages/example && bun run build:client \\",
      "  && bun build --compile --aot --outfile=/out/example src/index.ts",
      'CMD ["/usr/local/bin/example"]',
    ].join("\n"),
    ...TRACED_APP,
    [WORKER]: "initServerTracing({});",
  });
  expect(
    await checkTraceEntryPoints(
      root,
      new Map([
        ["example", SERVICE],
        ["other", WORKER],
      ]),
    ),
  ).toEqual({
    misnamed: [`other does not run ${WORKER}`],
    untraced: [],
  });
});
