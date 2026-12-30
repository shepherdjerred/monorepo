import path from "node:path";
import {
  BASELINES_GRACEFUL_SHUTDOWN_ALLOWLIST,
  BASELINES_HEALTH_PROBES_ALLOWLIST,
  BASELINES_PRISMA_MIGRATOR_ALLOWLIST,
  NON_TS_BUN_HOSTED_SERVICES,
} from "./baselines-allowlists.ts";
import {
  recordAllowlistResult,
  scanFiles,
  type GateReport,
} from "./helpers.ts";
import {
  CAPABILITY_MATRIX,
  isHosted,
  type CapabilityMatrixEntry,
} from "./matrix.ts";
import type { AllowlistEntry } from "./rules.ts";

const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", logLevel: "error" }),
  tsx: new Bun.Transpiler({ loader: "tsx", logLevel: "error" }),
};

function stripComments(relPath: string, text: string): string {
  return transpilers[relPath.endsWith("x") ? "tsx" : "ts"].transformSync(text);
}

function isProductionSource(relPath: string): boolean {
  const base = path.posix.basename(relPath);
  return (
    base !== "smoke.ts" &&
    !base.includes(".fixture.") &&
    !relPath.includes("/test-fixtures/") &&
    !relPath.includes("/fixtures/") &&
    !relPath.includes("/testing/")
  );
}

const CONSOLE_SERVER_IMPORT_RE = /["']@shepherdjerred\/console-server["']/u;
const CONSOLE_SERVER_CALL_RE = /\bcreateConsoleServer\s*\(/u;
const CONSOLE_SERVER_START_RE =
  /\.start\s*\(\s*(?:\{\s*(?:handleSignals\s*:\s*true\s*(?:,\s*)?)?\}\s*)?\)/u;
const HEALTHZ_RE = /["'`]\/healthz["'`]/u;
const READYZ_RE = /["'`]\/readyz["'`]/u;
const DIRECT_SIGTERM_RE =
  /\bprocess\.(?:on|once|addListener)\s*\(\s*["'`]SIGTERM["'`]/u;
const DIRECT_SIGINT_RE =
  /\bprocess\.(?:on|once|addListener)\s*\(\s*["'`]SIGINT["'`]/u;
const PROCESS_LISTENER_RE = /\bprocess\.(?:on|once|addListener)\s*\(/u;
const SIGNAL_PAIR_ARRAY_RE =
  /\[\s*["'`]SIGTERM["'`]\s*,\s*["'`]SIGINT["'`]\s*\]|\[\s*["'`]SIGINT["'`]\s*,\s*["'`]SIGTERM["'`]\s*\]/u;
const PRISMA_MIGRATOR_IMPORT_RE = /["']@shepherdjerred\/prisma-migrator["']/u;

export type BaselinesGateOptions = {
  readonly matrix?: readonly CapabilityMatrixEntry[];
  readonly nonTsBunServices?: ReadonlyMap<string, string>;
  readonly healthProbesAllowlist?: readonly AllowlistEntry[];
  readonly gracefulShutdownAllowlist?: readonly AllowlistEntry[];
  readonly prismaMigratorAllowlist?: readonly AllowlistEntry[];
};

type WorkspaceSignals = {
  readonly usesConsoleServer: boolean;
  readonly startsConsoleServerWithSignals: boolean;
  readonly hasHealthz: boolean;
  readonly hasReadyz: boolean;
  readonly hasSigtermHandler: boolean;
  readonly hasSigintHandler: boolean;
};

const EMPTY_SIGNALS: WorkspaceSignals = {
  usesConsoleServer: false,
  startsConsoleServerWithSignals: false,
  hasHealthz: false,
  hasReadyz: false,
  hasSigtermHandler: false,
  hasSigintHandler: false,
};

function signalsFromCode(code: string): WorkspaceSignals {
  const hasPairLoop =
    PROCESS_LISTENER_RE.test(code) && SIGNAL_PAIR_ARRAY_RE.test(code);
  return {
    usesConsoleServer:
      CONSOLE_SERVER_IMPORT_RE.test(code) && CONSOLE_SERVER_CALL_RE.test(code),
    startsConsoleServerWithSignals: CONSOLE_SERVER_START_RE.test(code),
    hasHealthz: HEALTHZ_RE.test(code),
    hasReadyz: READYZ_RE.test(code),
    hasSigtermHandler: DIRECT_SIGTERM_RE.test(code) || hasPairLoop,
    hasSigintHandler: DIRECT_SIGINT_RE.test(code) || hasPairLoop,
  };
}

function mergeSignals(
  left: WorkspaceSignals,
  right: WorkspaceSignals,
): WorkspaceSignals {
  return {
    usesConsoleServer: left.usesConsoleServer || right.usesConsoleServer,
    startsConsoleServerWithSignals:
      left.startsConsoleServerWithSignals ||
      right.startsConsoleServerWithSignals,
    hasHealthz: left.hasHealthz || right.hasHealthz,
    hasReadyz: left.hasReadyz || right.hasReadyz,
    hasSigtermHandler: left.hasSigtermHandler || right.hasSigtermHandler,
    hasSigintHandler: left.hasSigintHandler || right.hasSigintHandler,
  };
}

async function inspectWorkspaceRuntime(
  root: string,
  workspace: string,
): Promise<WorkspaceSignals> {
  const files = await scanFiles(
    root,
    `${workspace}/src/**/*.{ts,tsx}`,
    isProductionSource,
  );
  let combined = EMPTY_SIGNALS;
  for (const relPath of files) {
    const code = stripComments(
      relPath,
      await Bun.file(path.join(root, relPath)).text(),
    );
    combined = mergeSignals(combined, signalsFromCode(code));
  }
  return combined;
}

async function usesPrismaMigrator(
  root: string,
  workspace: string,
): Promise<boolean> {
  const pkgFile = Bun.file(path.join(root, workspace, "package.json"));
  if (!(await pkgFile.exists())) return false;
  const pkgText = await pkgFile.text();
  if (!pkgText.includes('"@shepherdjerred/prisma-migrator"')) return false;

  const files = await scanFiles(
    root,
    `${workspace}/{src,scripts}/**/*.{ts,tsx}`,
    isProductionSource,
  );
  for (const relPath of files) {
    const code = stripComments(
      relPath,
      await Bun.file(path.join(root, relPath)).text(),
    );
    if (PRISMA_MIGRATOR_IMPORT_RE.test(code)) return true;
  }
  return false;
}

function resolveProcessWorkspace(
  entry: CapabilityMatrixEntry,
  matrix: readonly CapabilityMatrixEntry[],
): string {
  if (entry.runsIn === undefined) return entry.workspace;
  const host = matrix.find((candidate) => candidate.workspace === entry.runsIn);
  if (host === undefined) {
    throw new Error(`${entry.workspace} runs in unknown ${entry.runsIn}`);
  }
  return host.workspace;
}

function isHttpHostedClass(entry: CapabilityMatrixEntry): boolean {
  return (
    entry.workloadClass === "console" || entry.workloadClass === "hosted-web"
  );
}

function hasHttpProbes(signals: WorkspaceSignals): boolean {
  return signals.usesConsoleServer || (signals.hasHealthz && signals.hasReadyz);
}

function hasGracefulShutdown(signals: WorkspaceSignals): boolean {
  const consoleShutdown =
    signals.usesConsoleServer && signals.startsConsoleServerWithSignals;
  const directShutdown = signals.hasSigtermHandler && signals.hasSigintHandler;
  return consoleShutdown || directShutdown;
}

function findStaleExclusions(
  hostedSet: ReadonlySet<string>,
  nonTsBun: ReadonlyMap<string, string>,
): string[] {
  return [...nonTsBun.keys()]
    .toSorted()
    .filter((excluded) => !hostedSet.has(excluded))
    .map((excluded) => `non-ts-bun-hosted: stale exclusion entry ${excluded}`);
}

type BaselineScanResult = {
  readonly httpChecked: number;
  readonly prismaChecked: number;
  readonly missingHealthProbes: readonly string[];
  readonly missingGracefulShutdown: readonly string[];
  readonly missingPrismaMigrator: readonly string[];
};

async function scanHostedBaselines(
  root: string,
  matrix: readonly CapabilityMatrixEntry[],
  tsBunHosted: readonly CapabilityMatrixEntry[],
): Promise<BaselineScanResult> {
  const signalCache = new Map<string, WorkspaceSignals>();
  const getSignals = async (workspace: string): Promise<WorkspaceSignals> => {
    const cached = signalCache.get(workspace);
    if (cached !== undefined) return cached;
    const measured = await inspectWorkspaceRuntime(root, workspace);
    signalCache.set(workspace, measured);
    return measured;
  };

  const missingHealthProbes: string[] = [];
  const missingGracefulShutdown: string[] = [];
  const missingPrismaMigrator: string[] = [];
  let httpChecked = 0;
  let prismaChecked = 0;

  for (const entry of tsBunHosted) {
    if (isHttpHostedClass(entry)) {
      httpChecked += 1;
      if (!hasHttpProbes(await getSignals(entry.workspace))) {
        missingHealthProbes.push(entry.workspace);
      }
    }

    const hostWorkspace = resolveProcessWorkspace(entry, matrix);
    if (!hasGracefulShutdown(await getSignals(hostWorkspace))) {
      missingGracefulShutdown.push(entry.workspace);
    }

    const schemaFile = Bun.file(
      path.join(root, entry.workspace, "prisma/schema.prisma"),
    );
    if (await schemaFile.exists()) {
      prismaChecked += 1;
      if (!(await usesPrismaMigrator(root, entry.workspace))) {
        missingPrismaMigrator.push(entry.workspace);
      }
    }
  }

  return {
    httpChecked,
    prismaChecked,
    missingHealthProbes,
    missingGracefulShutdown,
    missingPrismaMigrator,
  };
}

/**
 * Gate 9 (`baselines`): Operational baselines across all first-party hosted
 * TS/Bun services in `CAPABILITY_MATRIX`:
 *
 *   1. Health/readiness probes (`/healthz` + `/readyz`, or `@shepherdjerred/console-server`)
 *   2. Graceful shutdown (`SIGTERM` + `SIGINT`, or `@shepherdjerred/console-server` `.start()`, or host `runsIn`)
 *   3. Prisma migrations (`@shepherdjerred/prisma-migrator` for any hosted workspace with `prisma/schema.prisma`)
 */
export async function runBaselinesGate(
  root: string,
  options?: BaselinesGateOptions,
): Promise<GateReport> {
  const matrix = options?.matrix ?? CAPABILITY_MATRIX;
  const nonTsBun = options?.nonTsBunServices ?? NON_TS_BUN_HOSTED_SERVICES;

  const hostedEntries = matrix.filter((entry) => isHosted(entry));
  const hostedSet = new Set(hostedEntries.map((entry) => entry.workspace));
  const violations: string[] = [];
  const staleAllowlist = findStaleExclusions(hostedSet, nonTsBun);

  const tsBunHosted = hostedEntries.filter(
    (entry) => !nonTsBun.has(entry.workspace),
  );
  const scan = await scanHostedBaselines(root, matrix, tsBunHosted);

  const allowlistedCount =
    recordAllowlistResult({
      label: "health-probes",
      observed: scan.missingHealthProbes,
      allowlist:
        options?.healthProbesAllowlist ?? BASELINES_HEALTH_PROBES_ALLOWLIST,
      violations,
      staleAllowlist,
    }) +
    recordAllowlistResult({
      label: "graceful-shutdown",
      observed: scan.missingGracefulShutdown,
      allowlist:
        options?.gracefulShutdownAllowlist ??
        BASELINES_GRACEFUL_SHUTDOWN_ALLOWLIST,
      violations,
      staleAllowlist,
    }) +
    recordAllowlistResult({
      label: "prisma-migrator",
      observed: scan.missingPrismaMigrator,
      allowlist:
        options?.prismaMigratorAllowlist ?? BASELINES_PRISMA_MIGRATOR_ALLOWLIST,
      violations,
      staleAllowlist,
    });

  return {
    id: "baselines",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `${String(scan.httpChecked)} HTTP services (/healthz+/readyz), ${String(tsBunHosted.length)} hosted TS/Bun services (SIGTERM/SIGINT), ${String(scan.prismaChecked)} Prisma services (@shepherdjerred/prisma-migrator), ${String(allowlistedCount)} allowlisted`,
  };
}
