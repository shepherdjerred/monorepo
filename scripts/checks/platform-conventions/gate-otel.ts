import path from "node:path";
import { TRACE_ENTRY_POINTS } from "../../../packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts";
import {
  recordAllowlistResult,
  scanFiles,
  type GateReport,
} from "./helpers.ts";
import { CAPABILITY_MATRIX, isHosted } from "./matrix.ts";
import { checkWorkloadTracing } from "./otel-workload.ts";
import {
  OTEL_LEGACY_DIALECT_ALLOWLIST,
  OTEL_MISSING_ENV_ALLOWLIST,
  OTEL_MISSING_INIT_ALLOWLIST,
  UNTRACED_ENTRY_POINT_ALLOWLIST,
} from "./rules.ts";
import { checkTraceEntryPoints } from "./trace-entry-points.ts";

export async function runOtelGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const nonHomelabFiles = await scanFiles(
    root,
    "packages/**/*.{ts,tsx,js,rs,go}",
    (relPath) => !relPath.startsWith("packages/homelab/"),
  );
  for (const relPath of nonHomelabFiles) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (text.includes("tempo.tempo.svc.cluster.local")) {
      violations.push(
        `Hardcoded tempo.tempo.svc.cluster.local bypass in ${relPath}; route through alloy-gateway:4318`,
      );
    }
  }

  const cdk8sFiles = await scanFiles(
    root,
    "packages/homelab/src/cdk8s/src/**/*.ts",
  );
  const legacyOtelFiles: string[] = [];
  for (const relPath of cdk8sFiles) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (/\bOTLP_ENDPOINT\b|\bTELEMETRY_ENABLED\b/u.test(text)) {
      legacyOtelFiles.push(relPath);
    }
  }
  let allowlistedCount = recordAllowlistResult({
    label: "legacy-otel-dialect",
    observed: legacyOtelFiles,
    allowlist: OTEL_LEGACY_DIALECT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  const missingOtelEnv: string[] = [];
  const missingOtelInit: string[] = [];
  let symmetricCount = 0;
  for (const entry of CAPABILITY_MATRIX) {
    if (!isHosted(entry)) continue;
    const status = await checkWorkloadTracing(root, entry);
    if (status === "ok") symmetricCount += 1;
    else if (status === "missing-env") missingOtelEnv.push(entry.workspace);
    else missingOtelInit.push(entry.workspace);
  }
  allowlistedCount += recordAllowlistResult({
    label: "otel-trace-env",
    observed: missingOtelEnv,
    allowlist: OTEL_MISSING_ENV_ALLOWLIST,
    violations,
    staleAllowlist,
  });
  allowlistedCount += recordAllowlistResult({
    label: "otel-source-init",
    observed: missingOtelInit,
    allowlist: OTEL_MISSING_INIT_ALLOWLIST,
    violations,
    staleAllowlist,
  });
  const { misnamed, untraced } = await checkTraceEntryPoints(
    root,
    TRACE_ENTRY_POINTS,
  );
  violations.push(...misnamed.map((entry) => `trace-entry-point: ${entry}`));
  allowlistedCount += recordAllowlistResult({
    label: "trace-entry-point",
    observed: untraced,
    allowlist: UNTRACED_ENTRY_POINT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "otel",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `0 Tempo bypasses, ${String(symmetricCount)} CDK8s<->source OTel workloads and ${String(TRACE_ENTRY_POINTS.size)} container entry points verified, ${String(allowlistedCount)} allowlisted`,
  };
}
