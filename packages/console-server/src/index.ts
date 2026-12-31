export {
  createConsoleServer,
  type ConsoleServer,
  type ConsoleServerOptions,
  type FetchHandler,
  type RequestLogLine,
} from "./server.ts";
export {
  identityOf,
  peerAddressOf,
  requestIdOf,
  setRequestIdleTimeout,
  type ConsoleBindings,
  type ConsoleEnv,
  type ConsoleVariables,
} from "./context.ts";
export {
  ANONYMOUS,
  IdentityRejectedError,
  LOOPBACK_PROXIES,
  constantTimeEqual,
  machineToken,
  parseTrustedProxies,
  resolveIdentity,
  tailscaleIdentity,
  type ConsoleIdentity,
  type ConsoleMachine,
  type ConsoleViewer,
  type IdentityRequest,
  type IdentityScheme,
  type MachineCredential,
  type TailscaleIdentityOptions,
  type TrustedProxies,
} from "./identity.ts";
export {
  createProjectedKubernetesReader,
  type KubernetesReader,
  type ProjectedKubernetesFetch,
  type ProjectedKubernetesReaderOptions,
} from "./projected-kubernetes-reader.ts";
export {
  TailscaleIngressIdentityError,
  type TailscaleIngressFailureReason,
} from "./tailscale-ingress-error.ts";
export {
  createTrustedTailscaleProxyAddresses,
  type TailscaleIngressIdentity,
  type TrustedTailscaleProxyOptions,
} from "./tailscale-ingress.ts";
export {
  createConsoleRegistry,
  httpMetrics,
  metricPrefix,
  type HttpMetrics,
} from "./metrics.ts";
export {
  createConsoleTRPC,
  reportableTRPCError,
  type ConsoleContextInput,
  type ConsoleTRPCContext,
  type ConsoleTRPCOptions,
  type ConsoleTRPCRootOptions,
} from "./trpc.ts";
export { cacheControlFor, readConsoleIndex } from "./static.ts";
export { verifyConsoleSpaSmoke } from "./smoke.ts";
export {
  consoleErrorReportingFromEnv,
  reportConsoleError,
  runWithConsoleErrorReporting,
  type ReportError,
} from "./error-reporting.ts";
export {
  reportRejectedMachine,
  reportRepeatingFailure,
  type ErrorContext,
  type ReportRepeatingFailure,
} from "@shepherdjerred/bugsink-config/server";
export {
  buildServerThemeCookie,
  tailnetReadOnlyCors,
  type ServerThemePreference,
} from "./cors.ts";
export {
  initConsoleTracing,
  type ConsoleTracingHandle,
  type ConsoleTracingOptions,
} from "./otel.ts";
export {
  createEventBus,
  DEFAULT_SSE_HEARTBEAT_MS,
  DEFAULT_SSE_MAX_QUEUED,
  streamEventBusSSE,
  type EventBus,
  type EventBusListener,
  type EventBusOptions,
  type EventBusSSEOptions,
} from "./event-bus.ts";
export { traceRequest } from "./request-span.ts";
export {
  CliUsageError,
  createDaemonErrorReporter,
  flushCliErrors,
  initCliErrorReporting,
  isUsageError,
  reportCliError,
  runCliWithErrorReporting,
  safeCliOperation,
  type CliComponent,
  type CliErrorReportingOptions,
  type DaemonErrorReporter,
} from "@shepherdjerred/bugsink-config/cli";
