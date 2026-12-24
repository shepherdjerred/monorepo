import path from "node:path";
import {
  serviceActivationConstant,
  TAILNET_DOMAIN,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";

export function activationConstant(name: string): string {
  return serviceActivationConstant(name);
}

export function serviceTailnetDomain(): string {
  return TAILNET_DOMAIN;
}

const TRACE_ENTRY_POINTS_PATH =
  "packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts";

export async function detectReportingSource(
  root: string,
  name: string,
): Promise<string> {
  const candidates = [
    `packages/${name}/src/observability.ts`,
    `packages/${name}/src/index.ts`,
    `packages/${name}/src/main.rs`,
  ];
  for (const candidate of candidates) {
    if (await Bun.file(path.join(root, candidate)).exists()) {
      return candidate;
    }
  }
  return `packages/${name}/src/index.ts`;
}

function addTraceEntryPoint(
  text: string,
  name: string,
  source: string,
): string {
  const entries = [
    ...text.matchAll(/^ {2}(?:\/\/[^\n]*\n {2})*\[\s*"([^"]+)"/gmu),
  ];
  if (entries.length === 0) {
    throw new Error("trace-entry-points.ts: found no entry to insert beside");
  }
  if (entries.some(([, entry]) => entry === name)) return text;
  const after =
    entries.find(([, entry]) => entry !== undefined && entry > name)?.index ??
    text.lastIndexOf("]);");
  const line = `  [${JSON.stringify(name)}, ${JSON.stringify(source)}],\n`;
  return `${text.slice(0, after)}${line}${text.slice(after)}`;
}

/**
 * For a service that exports traces, names the file its image starts in
 * `trace-entry-points.ts`. Not part of preparing the service: a prepared chart
 * renders no container, and the fleet policy test rejects an unused entry.
 */
export async function traceEntryPointEdits(
  root: string,
  name: string,
  resourceSource: string,
): Promise<Record<string, string>> {
  if (!/\b(?:telemetryEnv|otelEnv)\(/u.test(resourceSource)) return {};
  const rust = `packages/${name}/src/main.rs`;
  const source = (await Bun.file(path.join(root, rust)).exists())
    ? rust
    : `packages/${name}/src/index.ts`;
  const text = await Bun.file(path.join(root, TRACE_ENTRY_POINTS_PATH)).text();
  return { [TRACE_ENTRY_POINTS_PATH]: addTraceEntryPoint(text, name, source) };
}
