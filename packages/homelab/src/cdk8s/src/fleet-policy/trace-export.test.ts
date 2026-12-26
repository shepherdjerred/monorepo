import { expect, test } from "vitest";
import { OTLP_GATEWAY_BASE_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/otlp.ts";
import { fleetOf, workload } from "./fleet-fixtures.ts";
import type { FleetWorkload } from "./fleet.ts";
import {
  containersWithoutTraceExport,
  traceEntryPointMismatches,
} from "./trace-export.ts";

const FIRST_PARTY = "{{ required `Delivery requires image:web` .Values.web }}";
const COLLECTOR = { OTEL_EXPORTER_OTLP_ENDPOINT: OTLP_GATEWAY_BASE_URL };

function running(
  image: string,
  env: Readonly<Record<string, string>>,
  runsToCompletion = false,
  command?: string[],
): FleetWorkload {
  const base = workload("frontend", "web", 3000, env);
  return {
    ...base,
    containers: base.containers.map((container) => ({
      ...container,
      runsToCompletion,
      spec: {
        ...container.spec,
        image,
        ...(command === undefined ? {} : { command }),
      },
    })),
  };
}

test.each([
  ["no collector", {}],
  ["another address", { OTEL_EXPORTER_OTLP_ENDPOINT: "http://tempo:4318" }],
  ["tracing switched off", { ...COLLECTOR, TELEMETRY_ENABLED: "False" }],
])("a first-party container with %s is reported", (_, env) => {
  expect(
    containersWithoutTraceExport(
      fleetOf({ workloads: [running(FIRST_PARTY, env)] }),
    ),
  ).toEqual(["frontend/web/main"]);
});

test.each([
  ["a configured container", running(FIRST_PARTY, COLLECTOR)],
  ["an upstream image", running("docker.io/library/caddy:2", {})],
  ["an init container", running(FIRST_PARTY, {}, true)],
])("%s is not", (_, current) => {
  expect(
    containersWithoutTraceExport(fleetOf({ workloads: [current] })),
  ).toEqual([]);
});

const DEFAULT_COMMAND = running(FIRST_PARTY, COLLECTOR);
const NAMED_SCRIPT = running(FIRST_PARTY, COLLECTOR, false, [
  "sh",
  "-c",
  "exec bun run src/worker.ts",
]);

test.each([
  [
    "the default command",
    DEFAULT_COMMAND,
    "web",
    '["web", "packages/web/src/index.ts"],',
  ],
  [
    "a script",
    NAMED_SCRIPT,
    "web src/worker.ts",
    '["web src/worker.ts", "packages/web/src/worker.ts"],',
  ],
])(
  "a traced container that runs %s is told the line that names it",
  (_, current, entry, line) => {
    const fleet = fleetOf({ workloads: [current] });
    const [problem, ...others] = traceEntryPointMismatches(fleet, new Map());
    expect(others).toEqual([]);
    expect(problem).toContain(`frontend/web/main runs ${entry},`);
    expect(problem).toContain(
      `add ${line} to packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts`,
    );
    expect(
      traceEntryPointMismatches(fleet, new Map([[entry, "src/index.ts"]])),
    ).toEqual([]);
  },
);

test("an entry point that no container runs is reported", () => {
  expect(
    traceEntryPointMismatches(
      fleetOf({ workloads: [DEFAULT_COMMAND] }),
      new Map([
        ["web", "src/index.ts"],
        ["web src/worker.ts", "src/worker.ts"],
      ]),
    ),
  ).toEqual([
    "no container runs web src/worker.ts: delete it from packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts",
  ]);
});
