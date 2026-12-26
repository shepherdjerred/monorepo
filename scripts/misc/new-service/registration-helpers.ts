import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  serviceActivationConstant,
  serviceSmokePort,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import type { ErrorsProjectSeedInfo } from "./k8s.ts";

/** Helper edits shared by `new-service-registrations.ts` and `new-service-activate.ts`. */

/** Escapes HTML text content (e.g. `<title>`). */
export function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Matches React `renderToString` HTML text escaping for SSR assertions. */
export function escapeReactSsrText(value: string): string {
  return escapeHtmlText(value)
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

/** Inserts `text` before the one occurrence of `anchor`. */
export function insertBefore(
  source: string,
  anchor: string,
  text: string,
  file: string,
): string {
  const index = source.indexOf(anchor);
  if (index === -1 || source.includes(anchor, index + anchor.length)) {
    throw new Error(
      `${file}: expected exactly one ${JSON.stringify(anchor)} to insert before`,
    );
  }
  return `${source.slice(0, index)}${text}${source.slice(index)}`;
}

/** Deterministic canonical Errors project seed info for a service slug. */
export function computeErrorsProjectSeed(
  seedProjectsSource: string,
  slug: string,
): ErrorsProjectSeedInfo {
  const ids = [...seedProjectsSource.matchAll(/\bid:\s*(\d+),/gu)].map((m) =>
    Number(m[1]),
  );
  const nextId = ids.length === 0 ? 1 : Math.max(...ids) + 1;
  const publicKey = createHash("sha256")
    .update(`shepherdjerred-errors-project:${slug}`)
    .digest("hex")
    .slice(0, 32);
  return { id: nextId, publicKey };
}

export function smokeCommand(options: ResolvedServiceScaffoldSpec): string {
  const { name, port, runtime } = options;
  if (runtime === "rust") {
    return `  ${JSON.stringify(name)}: {
    command: "/usr/local/bin/${name} --smoke",
  },
`;
  }
  const boundPort = serviceSmokePort(port ?? 7400);
  const url = `http://127.0.0.1:${String(boundPort)}/healthz`;
  return `  ${JSON.stringify(name)}: {
    command: [
      "set -eu",
      "cd /app/packages/${name}",
      "bun src/index.ts >/tmp/${name}-smoke.log 2>&1 &",
      "pid=$!",
      "trap 'if kill -0 $pid; then kill $pid; wait $pid || test $? -eq 143; fi' EXIT",
      "for _ in $(seq 1 30); do",
      \`  if bun -e 'const health = await fetch("${url}"); if (!health.ok) process.exit(1);'; then exit 0; fi\`,
      "  if ! kill -0 $pid; then cat /tmp/${name}-smoke.log; exit 1; fi",
      "  sleep 1",
      "done",
      "cat /tmp/${name}-smoke.log",
      "exit 1",
    ].join("\\n"),
    env: {
      HOST: "127.0.0.1",
      PORT: "${String(boundPort)}",
    },
  },
`;
}

export function addPackagesReadmeRow(
  text: string,
  options: ResolvedServiceScaffoldSpec,
): string {
  const row = `| [${options.name}](${options.name}/) | ${options.title} (${options.kind}, ${options.runtime}) |\n`;
  if (text.includes(`[${options.name}](${options.name}/)`)) {
    throw new Error(`packages/README.md already lists ${options.name}`);
  }
  return insertBefore(
    text,
    "\n## Discord streaming",
    `\n${row.trimEnd()}`,
    "packages/README.md",
  );
}

export function addConsoleRuleEntry(
  text: string,
  options: ResolvedServiceScaffoldSpec,
): string {
  if (text.includes(`id: "${options.name}"`)) {
    throw new Error(`console-stack-rules.ts already declares ${options.name}`);
  }
  const consoleKind = options.runtime === "rust" ? "rust-client" : "typescript";
  const entry = `  {
    id: "${options.name}",
    label: ${JSON.stringify(options.title)},
    directory: "packages/${options.name}",
    kind: "${consoleKind}",
  },
`;
  return insertBefore(
    text,
    '  {\n    id: "console-ui",',
    entry,
    "scripts/checks/console-stack-rules.ts",
  );
}

export function addSeedProjectEntry(
  text: string,
  options: ResolvedServiceScaffoldSpec,
  seed: ErrorsProjectSeedInfo,
): string {
  if (text.includes(`slug: "${options.name}"`)) {
    throw new Error(`seed-projects.ts already declares ${options.name}`);
  }
  const left = seed.publicKey.slice(0, 16);
  const right = seed.publicKey.slice(16);
  const entry = `  {
    id: ${String(seed.id)},
    slug: "${options.name}",
    name: ${JSON.stringify(options.title)},
    publicKey: joinPublicKey("${left}", "${right}"),
  },
`;
  const lastClose = text.lastIndexOf("];");
  if (lastClose === -1) {
    throw new Error("seed-projects.ts: missing closing ];");
  }
  return `${text.slice(0, lastClose)}${entry}${text.slice(lastClose)}`;
}

export function addFlagDeploymentEntry(text: string, name: string): string {
  const deploymentId = `${name}/prod`;
  if (text.includes(`id: "${deploymentId}"`)) {
    throw new Error(`deployments.ts already declares ${deploymentId}`);
  }
  const entry = `  {
    id: "${deploymentId}",
    catalog: "${name}",
    stage: "prod",
  },
`;
  return insertBefore(
    text,
    "] as const satisfies readonly FlagDeployment[];",
    entry,
    "packages/feature-flags/src/deployments.ts",
  );
}

export function addFlagUsageScope(text: string, name: string): string {
  const parsed = z
    .record(z.string(), z.array(z.string()))
    .parse(JSON.parse(text));
  if (name in parsed) {
    throw new Error(`flag-usage-scopes.json already declares ${name}`);
  }
  const sortedEntries = Object.entries({
    ...parsed,
    [name]: [`packages/${name}`],
  }).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(Object.fromEntries(sortedEntries), undefined, 2);
}

export function addKnipGenerateDependency(text: string, name: string): string {
  const dep = `"@shepherdjerred/${name}#generate"`;
  if (text.includes(dep)) {
    throw new Error(`turbo.json //#knip already depends on ${dep}`);
  }
  return insertBefore(
    text,
    '        "@shepherdjerred/oxlint-config#build",',
    `        ${dep},\n`,
    "turbo.json",
  );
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

const PREPARED_HOST_BLOCK_PATTERN =
  /(?:\/\/[^\n]*\n\s*)*host:\s*\{\s*host:\s*"([a-z][a-z0-9-]*)",\s*namespace:\s*"[a-z][a-z0-9-]*",\s*exposure:\s*"ingress",?\s*\}/u;

/** Extracts the prepared tailnet host label from `resources/<name>/index.ts`, if any. */
function extractPreparedHost(resourceSource: string): string | null {
  const match = PREPARED_HOST_BLOCK_PATTERN.exec(resourceSource);
  return match?.[1] ?? null;
}

/** Flips `<NAME>_ACTIVE` to `true` and replaces the prepared host literal with `tailnetService(...)`. */
export function activateResourceSource(
  source: string,
  name: string,
): { readonly source: string; readonly host: string | null } {
  const gate = serviceActivationConstant(name);
  const falseDecl = `export const ${gate} = false;`;
  const trueDecl = `export const ${gate} = true;`;
  if (!source.includes(falseDecl)) {
    throw new Error(
      `Expected \`${falseDecl}\` in resources/${name}/index.ts (is ${name} already active?)`,
    );
  }
  let next = source.replace(falseDecl, trueDecl);
  const host = extractPreparedHost(next);
  if (host !== null) {
    next = next.replace(
      PREPARED_HOST_BLOCK_PATTERN,
      `host: tailnetService("${host}")`,
    );
    if (!next.includes('from "homelab/src/platform-model.ts"')) {
      next = insertBefore(
        next,
        `import { firstPartyImageRecipe }`,
        `import { tailnetService } from "homelab/src/platform-model.ts";\n`,
        `resources/${name}/index.ts`,
      );
    }
  }
  return { source: next, host };
}
