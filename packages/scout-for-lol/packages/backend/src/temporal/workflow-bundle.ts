import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TemporalWorkflowSpanContext } from "@shepherdjerred/temporal-observability/interceptors";

const DEFAULT_WORKFLOW_BUNDLE_DIR = fileURLToPath(
  new URL("../../dist", import.meta.url),
);

/**
 * Prebuilt workflow bundles always include the OpenTelemetry workflow
 * interceptor. When call-graph tracing is disabled at runtime, register a
 * no-op `exporter` sink so Temporal does not log unregistered-sink errors on
 * every activation.
 */
export const NOOP_WORKFLOW_EXPORTER_SINK: TemporalWorkflowSpanContext = {
  exporter: {
    export: {
      callDuringReplay: false,
      fn() {
        // Intentionally drop workflow spans when call-graph tracing is off.
      },
    },
  },
};

export async function resolvePrebuiltScoutWorkflowBundlePath(
  bundleDir?: string,
): Promise<string | undefined> {
  const configuredDir = bundleDir ?? Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  const dir =
    configuredDir !== undefined && configuredDir.length > 0
      ? path.resolve(configuredDir)
      : DEFAULT_WORKFLOW_BUNDLE_DIR;
  const candidatePath = path.join(dir, "workflows-bundle.js");
  return (await Bun.file(candidatePath).exists()) ? candidatePath : undefined;
}

export async function scoutPrebuiltWorkflowOptions(
  sinks: TemporalWorkflowSpanContext | undefined,
  bundleDir?: string,
): Promise<
  | {
      readonly workflowBundle: { readonly codePath: string };
      readonly sinks: TemporalWorkflowSpanContext;
    }
  | undefined
> {
  const codePath = await resolvePrebuiltScoutWorkflowBundlePath(bundleDir);
  if (codePath === undefined) return undefined;
  return {
    workflowBundle: { codePath },
    sinks: sinks ?? NOOP_WORKFLOW_EXPORTER_SINK,
  };
}

export function workflowsPath(): string {
  return new URL(import.meta.resolve("@scout-for-lol/temporal/workflows"))
    .pathname;
}

export function workflowUiInterceptorPath(): string {
  return new URL(
    import.meta.resolve("@scout-for-lol/temporal/workflow-ui-interceptor"),
  ).pathname;
}
