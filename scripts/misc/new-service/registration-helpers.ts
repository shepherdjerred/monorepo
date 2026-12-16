import { createHash } from "node:crypto";
import { z } from "zod";
import {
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
