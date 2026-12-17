import path from "node:path";
import { z } from "zod";
import { checkErrorReporting } from "../error-reporting.ts";
import {
  ERRORS_BUGSINK_URL_ALLOWLIST,
  NON_ANALYTICS_PUBLIC_HOSTS,
  OTEL_LEGACY_DIALECT_ALLOWLIST,
  OTEL_MISSING_INIT_ALLOWLIST,
} from "./rules.ts";
import {
  anyFileMatches,
  recordAllowlistResult,
  resolveCdk8sPaths,
  scanFiles,
  type GateReport,
} from "./helpers.ts";
import { FLAGS_MISSING_EGRESS_ALLOWLIST } from "./infra-allowlists.ts";
import { CAPABILITY_MATRIX, type CapabilityMatrixEntry } from "./matrix.ts";

const POSTHOG_MARKERS = [
  "us.i.posthog.com",
  "us-assets.i.posthog.com",
  "us.posthog.com",
  "j.sjer.red",
  "posthog-js",
  "posthog-node",
  "window.posthog",
] as const;

const ERRORS_SDK_PATTERNS = [
  "Sentry.init",
  "Sentry.captureEvent",
  "Sentry.withScope",
  "initStaticBrowserErrors",
  "initConsoleBrowserErrors",
  "initConsoleErrorReporting",
  "initServerErrorReporting",
  "initializeGameObservability",
  "consoleErrorReporter",
  "runWithConsoleErrorReporting",
  "errorsServerOptions",
  "errorsBrowserOptions",
  "bugsinkServerOptions",
  "bugsinkBrowserOptions",
  "StormErrors",
  "errors_rust",
  "errorsgo",
  "FirstPartyErrorsClient",
  "createErrorReporter",
  "errorReporting",
  "createConsoleServer",
  "initErrorReporting",
  "initializeErrorReporting",
  "setupErrorReporting",
  "reportServerError",
  "initSentry",
  "initBugsink",
  "captureException",
] as const;

const OTEL_INIT_PATTERNS = [
  "NodeSDK",
  "initServerTracing",
  "initConsoleTracing",
  "createConsoleServer",
  "opentelemetry_otlp",
  "tracing_opentelemetry",
  "OtlpTraceExporter",
  "initObservability",
  "initializeTelemetry",
] as const;

const PlatformModelSubsetSchema = z.object({
  publicHostnames: z.array(z.object({ hostname: z.string() })),
  staticSites: z.array(z.object({ hostname: z.string() })),
});

const AnalyticsSitesSubsetSchema = z.object({
  sites: z.array(z.object({ hostname: z.string() })),
  excludedHosts: z.array(z.object({ hostname: z.string() })).optional(),
});

const ErrorComponentSchema = z.object({
  kind: z.string(),
  source: z.string().optional(),
});

const ErrorInventorySubsetSchema = z.record(
  z.string(),
  z.union([
    z.object({
      kind: z.literal("components"),
      components: z.record(z.string(), ErrorComponentSchema),
    }),
    ErrorComponentSchema,
  ]),
);

const ManagedFlagInventorySchema = z.object({
  deployments: z.record(z.string(), z.unknown()).optional(),
  flags: z.array(z.object({ namespace: z.string() })).optional(),
});

async function verifyErrorComponent(
  root: string,
  label: string,
  component: z.infer<typeof ErrorComponentSchema>,
  violations: string[],
): Promise<number> {
  if (component.kind === "gap") {
    violations.push(`error-reporting gap: ${label} has kind="gap"`);
    return 0;
  }
  if (component.kind !== "project" || component.source === undefined) {
    return 0;
  }
  const file = Bun.file(path.join(root, component.source));
  if (!(await file.exists())) return 1;
  const text = await file.text();
  if (!ERRORS_SDK_PATTERNS.some((pattern) => text.includes(pattern))) {
    violations.push(
      `error-reporting SDK init missing in ${component.source} (${label})`,
    );
  }
  return 1;
}

export async function runErrorsGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const reporting = await checkErrorReporting();
  violations.push(...reporting.errors);

  const inventory = ErrorInventorySubsetSchema.parse(
    await Bun.file(
      path.join(root, "scripts/checks/error-reporting-inventory.json"),
    ).json(),
  );
  let checkedSources = 0;
  for (const [serviceId, entry] of Object.entries(inventory)) {
    const components =
      entry.kind === "components" && "components" in entry
        ? Object.entries(entry.components)
        : [[serviceId, entry] as const];
    for (const [name, component] of components) {
      checkedSources += await verifyErrorComponent(
        root,
        `${serviceId}/${name}`,
        component,
        violations,
      );
    }
  }

  const files = await scanFiles(
    root,
    "packages/**/*.{ts,tsx,js,jsx,rs,go,java,swift,cs,json}",
  );
  const bugsinkFiles: string[] = [];
  for (const relPath of files) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (text.includes("bugsink.sjer.red")) bugsinkFiles.push(relPath);
  }
  const allowlistedCount = recordAllowlistResult({
    label: "bugsink.sjer.red",
    observed: bugsinkFiles,
    allowlist: ERRORS_BUGSINK_URL_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "errors",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `${String(reporting.count)} services, ${String(checkedSources)} SDK sources verified, ${String(allowlistedCount)} cutover aliases allowlisted`,
  };
}

async function checkWorkloadOtelSymmetry(
  root: string,
  entry: CapabilityMatrixEntry,
): Promise<"skipped" | "ok" | "missing"> {
  if (entry.cdk8sSource === undefined) return "skipped";
  const cdk8sPaths = await resolveCdk8sPaths(root, entry.cdk8sSource);
  const injectsOtel = await anyFileMatches(
    root,
    cdk8sPaths,
    (text) =>
      text.includes("otelEnv(") || text.includes("OTEL_EXPORTER_OTLP_ENDPOINT"),
  );
  if (!injectsOtel) return "skipped";
  const wsFiles = await scanFiles(
    root,
    `${entry.workspace}/**/*.{ts,tsx,rs,go}`,
  );
  const hasInit = await anyFileMatches(root, wsFiles, (text) =>
    OTEL_INIT_PATTERNS.some((pattern) => text.includes(pattern)),
  );
  return hasInit ? "ok" : "missing";
}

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

  const missingOtelInit: string[] = [];
  let symmetricCount = 0;
  for (const entry of CAPABILITY_MATRIX) {
    const status = await checkWorkloadOtelSymmetry(root, entry);
    if (status === "ok") symmetricCount += 1;
    else if (status === "missing") missingOtelInit.push(entry.workspace);
  }
  allowlistedCount += recordAllowlistResult({
    label: "otel-source-init",
    observed: missingOtelInit,
    allowlist: OTEL_MISSING_INIT_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "otel",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `0 Tempo bypasses, ${String(symmetricCount)} CDK8s<->source OTel workloads verified, ${String(allowlistedCount)} allowlisted`,
  };
}

async function isHostedFlagConsumer(
  root: string,
  entry: CapabilityMatrixEntry,
): Promise<boolean> {
  const isHosted =
    entry.workloadClass === "console" ||
    entry.workloadClass === "hosted-web" ||
    entry.workloadClass === "hosted-worker";
  if (!isHosted || entry.workspace === "packages/flags") return false;
  const pkgFile = Bun.file(path.join(root, entry.workspace, "package.json"));
  if (!(await pkgFile.exists())) return false;
  const pkgText = await pkgFile.text();
  return pkgText.includes('"@shepherdjerred/feature-flags"');
}

async function verifyFlagConsumer(input: {
  readonly root: string;
  readonly entry: CapabilityMatrixEntry;
  readonly deploymentsText: string;
  readonly inventoryNamespaces: ReadonlySet<string>;
  readonly violations: string[];
  readonly missingFlagsEgress: string[];
}): Promise<void> {
  const { entry, violations } = input;
  if (entry.flagCatalog === undefined) {
    violations.push(
      `${entry.workspace} depends on @shepherdjerred/feature-flags but has no flagCatalog in CAPABILITY_MATRIX`,
    );
    return;
  }
  if (!input.deploymentsText.includes(`catalog: "${entry.flagCatalog}"`)) {
    violations.push(
      `${entry.workspace} flagCatalog "${entry.flagCatalog}" missing from packages/feature-flags/src/deployments.ts`,
    );
  }
  if (!input.inventoryNamespaces.has(entry.flagCatalog)) {
    violations.push(
      `${entry.workspace} flagCatalog "${entry.flagCatalog}" has no flags in managed-flag-inventory.json`,
    );
  }
  if (entry.cdk8sSource === undefined) return;
  const cdk8sPaths = await resolveCdk8sPaths(input.root, entry.cdk8sSource);
  const hasEnv = await anyFileMatches(
    input.root,
    cdk8sPaths,
    (text) => text.includes("flagsEnv(") || text.includes("flagsEnvVars("),
  );
  if (!hasEnv) {
    violations.push(
      `${entry.workspace} depends on @shepherdjerred/feature-flags but CDK8s source is missing flagsEnv()`,
    );
  }
  const hasEgress = await anyFileMatches(input.root, cdk8sPaths, (text) =>
    text.includes("flagsEgress("),
  );
  if (!hasEgress) input.missingFlagsEgress.push(entry.workspace);
}

export async function runFlagsGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  for (const relPath of [
    "packages/feature-flags/src/config/schema.ts",
    "packages/feature-flags/src/config/load.ts",
  ]) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (
      /\.default\(\s*["']rest["']\s*\)/u.test(text) ||
      /\?\?\s*["']rest["']/u.test(text)
    ) {
      violations.push(
        `${relPath} defaults FLAGS_TRANSPORT to "rest" instead of "trpc"`,
      );
    }
  }

  for (const relPath of [
    ...(await scanFiles(root, "packages/feature-flags/src/**/*.ts")),
    "packages/homelab/src/cdk8s/src/misc/first-party/runtime-env.ts",
  ]) {
    const text = await Bun.file(path.join(root, relPath)).text();
    if (text.includes("UndeclaredFlagDocument")) {
      violations.push(
        `Banned UndeclaredFlagDocument reference found in ${relPath}`,
      );
    }
  }

  const deploymentsText = await Bun.file(
    path.join(root, "packages/feature-flags/src/deployments.ts"),
  ).text();
  const inventory = ManagedFlagInventorySchema.parse(
    await Bun.file(
      path.join(root, "packages/feature-flags/src/managed-flag-inventory.json"),
    ).json(),
  );
  const inventoryNamespaces = new Set(
    (inventory.flags ?? []).map((flag) => flag.namespace),
  );

  let verifiedConsumers = 0;
  const missingFlagsEgress: string[] = [];
  for (const entry of CAPABILITY_MATRIX) {
    if (!(await isHostedFlagConsumer(root, entry))) continue;
    verifiedConsumers += 1;
    await verifyFlagConsumer({
      root,
      entry,
      deploymentsText,
      inventoryNamespaces,
      violations,
      missingFlagsEgress,
    });
  }

  const allowlistedCount = recordAllowlistResult({
    label: "flags-egress",
    observed: missingFlagsEgress,
    allowlist: FLAGS_MISSING_EGRESS_ALLOWLIST,
    violations,
    staleAllowlist,
  });

  return {
    id: "flags",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount,
    summary: `FLAGS_TRANSPORT=trpc, 0 UndeclaredFlagDocument, ${String(verifiedConsumers)} hosted consumers verified (flagsEnv + flagsEgress)`,
  };
}

async function scanPosthogMarkers(
  root: string,
  violations: string[],
): Promise<void> {
  const files = await scanFiles(
    root,
    "packages/**/*.{ts,tsx,js,jsx,astro,json}",
  );
  for (const relPath of files) {
    const text = await Bun.file(path.join(root, relPath)).text();
    for (const marker of POSTHOG_MARKERS) {
      if (text.includes(marker)) {
        violations.push(
          `Retired PostHog marker "${marker}" found in ${relPath}`,
        );
      }
    }
  }
}

export async function runAnalyticsGate(root: string): Promise<GateReport> {
  const violations: string[] = [];
  const staleAllowlist: string[] = [];

  const platformModel = PlatformModelSubsetSchema.parse(
    await Bun.file(
      path.join(root, "packages/homelab/src/platform-model.json"),
    ).json(),
  );
  const analyticsSites = AnalyticsSitesSubsetSchema.parse(
    await Bun.file(path.join(root, "config/analytics-sites.json")).json(),
  );
  const trackedHosts = new Set([
    ...analyticsSites.sites.map((site) => site.hostname),
    ...(analyticsSites.excludedHosts ?? []).map((host) => host.hostname),
  ]);

  for (const site of platformModel.staticSites) {
    if (!trackedHosts.has(site.hostname)) {
      violations.push(
        `Static site "${site.hostname}" in platform-model.json is missing from config/analytics-sites.json (sites or excludedHosts)`,
      );
    }
  }
  for (const pub of platformModel.publicHostnames) {
    if (
      !trackedHosts.has(pub.hostname) &&
      !NON_ANALYTICS_PUBLIC_HOSTS.has(pub.hostname)
    ) {
      violations.push(
        `Public hostname "${pub.hostname}" in platform-model.json must be registered in config/analytics-sites.json or NON_ANALYTICS_PUBLIC_HOSTS`,
      );
    }
  }
  const publicHostSet = new Set(
    platformModel.publicHostnames.map((entry) => entry.hostname),
  );
  for (const host of NON_ANALYTICS_PUBLIC_HOSTS.keys()) {
    if (!publicHostSet.has(host) || trackedHosts.has(host)) {
      staleAllowlist.push(`NON_ANALYTICS_PUBLIC_HOSTS: stale entry "${host}"`);
    }
  }

  await scanPosthogMarkers(root, violations);

  return {
    id: "analytics",
    ok: violations.length === 0 && staleAllowlist.length === 0,
    violations,
    staleAllowlist,
    allowlistedCount: NON_ANALYTICS_PUBLIC_HOSTS.size,
    summary: `${String(platformModel.staticSites.length)} static sites + ${String(platformModel.publicHostnames.length)} public hosts classified, 0 PostHog markers`,
  };
}
