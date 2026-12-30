#!/usr/bin/env bun
/**
 * Unified Capability Matrix Conformance Gate.
 *
 * Classifies every workspace in root `package.json` and enforces nine
 * first-party platform convention gates using bidirectional shrinking
 * allowlists (new violations fail; stale allowlist entries fail):
 *
 *   1. errors       — error-reporting inventory + SDK init + bugsink.sjer.red ban
 *   2. otel         — OTel source<->CDK8s symmetry, container entry points, Tempo bypass & legacy dialect bans
 *   3. flags        — FLAGS_TRANSPORT=trpc default + UndeclaredFlagDocument ban + deployment/env symmetry
 *   4. analytics    — platform-model public/static coverage in analytics-sites.json + repo-wide PostHog ban
 *   5. console      — CONSOLES <-> operator console registry alignment
 *   6. onepassword  — onePasswordSecret() enforcement + zero optional secret refs + semantic op:// fields
 *   7. cdk8s        — ArgoCD syncPolicy, firstPartyImageRecipe(), FirstPartyWebService/Worker, ndots: 2
 *   8. scheduler    — server-side setInterval ban outside explicit heartbeats/polls/watchdogs
 *   9. baselines    — hosted TS/Bun service /healthz+/readyz probes, SIGTERM/SIGINT shutdown, and @shepherdjerred/prisma-migrator
 *
 * Usage:
 *   bun scripts/checks/platform-conventions/index.ts [--json] [--gate <id>]
 */

import path from "node:path";
import { z } from "zod";
import { ALL_GATES, type GateId } from "./rules.ts";
import { runBaselinesGate } from "./gate-baselines.ts";
import { runAnalyticsGate, runErrorsGate, runFlagsGate } from "./gates-core.ts";
import { runOtelGate } from "./gate-otel.ts";
import {
  runCdk8sGate,
  runConsoleGate,
  runOnePasswordGate,
  runSchedulerGate,
} from "./gates-infra.ts";
import type { GateReport } from "./helpers.ts";
import { CAPABILITY_MATRIX } from "./matrix.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const RootPackageSchema = z.object({
  workspaces: z.array(z.string()),
});

export type ConventionsReport = {
  readonly ok: boolean;
  readonly workspaceCount: number;
  readonly matrixErrors: readonly string[];
  readonly gates: readonly GateReport[];
};

async function checkMatrixCompleteness(root: string): Promise<{
  workspaceCount: number;
  errors: string[];
}> {
  const rootPkg = RootPackageSchema.parse(
    await Bun.file(path.join(root, "package.json")).json(),
  );
  const declared = new Set(rootPkg.workspaces);
  const matrixSet = new Set(CAPABILITY_MATRIX.map((entry) => entry.workspace));
  const errors: string[] = [];

  for (const ws of [...declared].toSorted()) {
    if (!matrixSet.has(ws)) {
      errors.push(
        `Workspace "${ws}" is missing from CAPABILITY_MATRIX in scripts/checks/platform-conventions/matrix.ts`,
      );
    }
  }
  for (const ws of [...matrixSet].toSorted()) {
    if (!declared.has(ws)) {
      errors.push(
        `Stale CAPABILITY_MATRIX entry "${ws}" is not in root package.json workspaces`,
      );
    }
  }
  return { workspaceCount: declared.size, errors };
}

const GATE_RUNNERS: Readonly<
  Record<GateId, (root: string) => Promise<GateReport>>
> = {
  errors: runErrorsGate,
  otel: runOtelGate,
  flags: runFlagsGate,
  analytics: runAnalyticsGate,
  console: runConsoleGate,
  onepassword: runOnePasswordGate,
  cdk8s: runCdk8sGate,
  scheduler: runSchedulerGate,
  baselines: runBaselinesGate,
};

export async function checkPlatformConventions(options?: {
  readonly root?: string;
  readonly gates?: readonly GateId[];
}): Promise<ConventionsReport> {
  const root = options?.root ?? REPO_ROOT;
  const selectedGates = options?.gates ?? ALL_GATES;

  const [matrix, gates] = await Promise.all([
    checkMatrixCompleteness(root),
    Promise.all(selectedGates.map((gateId) => GATE_RUNNERS[gateId](root))),
  ]);

  const ok = matrix.errors.length === 0 && gates.every((gate) => gate.ok);

  return {
    ok,
    workspaceCount: matrix.workspaceCount,
    matrixErrors: matrix.errors,
    gates,
  };
}

export function formatConventionsReport(report: ConventionsReport): string {
  const lines: string[] = [
    `Platform Conventions Gate — ${String(report.workspaceCount)} workspaces classified`,
    "",
    "| Gate        | Status | Allowlisted | Summary |",
    "| ----------- | ------ | ----------: | ------- |",
  ];
  for (const gate of report.gates) {
    const status = gate.ok ? "PASS" : "FAIL";
    lines.push(
      `| ${gate.id.padEnd(11)} | ${status.padEnd(6)} | ${String(gate.allowlistedCount).padStart(11)} | ${gate.summary} |`,
    );
  }
  if (report.matrixErrors.length > 0) {
    lines.push("", "Matrix errors:");
    for (const error of report.matrixErrors) lines.push(`  ✗ ${error}`);
  }
  for (const gate of report.gates) {
    if (gate.violations.length > 0 || gate.staleAllowlist.length > 0) {
      lines.push("", `Gate "${gate.id}" failures:`);
      for (const violation of gate.violations) lines.push(`  ✗ ${violation}`);
      for (const stale of gate.staleAllowlist) lines.push(`  ✗ ${stale}`);
    }
  }
  return lines.join("\n");
}

function parseGateArg(argv: readonly string[]): {
  readonly json: boolean;
  readonly gates?: readonly GateId[];
} {
  const json = argv.includes("--json");
  const gateIndex = argv.indexOf("--gate");
  if (gateIndex === -1) return { json };
  const raw = argv[gateIndex + 1];
  const parsed = z.enum(ALL_GATES).safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Unknown --gate "${raw ?? ""}". Expected one of: ${ALL_GATES.join(", ")}`,
    );
  }
  return { json, gates: [parsed.data] };
}

if (import.meta.main) {
  const { json, gates } = parseGateArg(process.argv.slice(2));
  const report = await checkPlatformConventions(
    gates === undefined ? undefined : { gates },
  );
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatConventionsReport(report));
  }
  if (!report.ok) {
    process.exitCode = 1;
  }
}
