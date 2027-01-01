import { Duration, Size } from "cdk8s";
import {
  Capability,
  Cpu,
  Probe,
  Protocol,
  SeccompProfileType,
} from "cdk8s-plus-31";
import {
  SCOUT_STARTUP_PROBE_PERIOD_SECONDS,
  SCOUT_STARTUP_PROBE_FAILURE_THRESHOLD,
} from "@shepherdjerred/homelab/cdk8s/src/scout-release-budgets.ts";

/** The port every Scout runtime role serves its HTTP surface on. */
export const SCOUT_HTTP_PORT = 3000;

/**
 * The probe set shared by every Scout runtime role.
 *
 * Identical across roles on purpose, and not an accident of copying: `/ping`,
 * `/livez` and `/healthz` are the `admin` HTTP surface, which
 * `backend/src/http/admin-server.ts` binds on the same port as the full server
 * precisely so a probe definition does not have to know which role it is
 * pointed at. The generous startup budget covers a cold report-lake fold.
 */
export function scoutRuntimeProbes() {
  return {
    startup: Probe.fromHttpGet("/ping", {
      port: SCOUT_HTTP_PORT,
      periodSeconds: Duration.seconds(SCOUT_STARTUP_PROBE_PERIOD_SECONDS),
      failureThreshold: SCOUT_STARTUP_PROBE_FAILURE_THRESHOLD,
    }),
    liveness: Probe.fromHttpGet("/livez", {
      port: SCOUT_HTTP_PORT,
      periodSeconds: Duration.seconds(30),
      failureThreshold: 3,
    }),
    readiness: Probe.fromHttpGet("/healthz", {
      port: SCOUT_HTTP_PORT,
      periodSeconds: Duration.seconds(30),
      failureThreshold: 3,
    }),
  };
}

/**
 * Explicit uid 0 until the /data ZFS PVC ownership is migrated to 1000:1000 —
 * the image itself defaults to USER 1000:1000, so omitting `user: 0` here
 * would crash-loop prod/beta on root-owned /data.
 */
export const SCOUT_ROOT_DATA_SECURITY_CONTEXT = {
  user: 0,
  ensureNonRoot: false,
  readOnlyRootFilesystem: false,
  allowPrivilegeEscalation: false,
  capabilities: { drop: [Capability.ALL] },
  seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
};

/** Shared admin surface and baseline reservation for Scout's split roles. */
export function scoutAdminRoleContainerBase(memoryRequest: Size) {
  return {
    image:
      '{{ required `Delivery requires image:scout-for-lol` (get (get (.Values.delivery | default dict) "images" | default dict) "scout-for-lol") }}',
    ports: [{ name: "port-3000", number: 3000, protocol: Protocol.TCP }],
    securityContext: SCOUT_ROOT_DATA_SECURITY_CONTEXT,
    resources: {
      cpu: { request: Cpu.millis(50) },
      memory: {
        // Each role requests its measured p95 working set (7d, 2026-10-31),
        // not simultaneous voice/query peaks. Both retain 8Gi for voice,
        // DuckDB and report bursts.
        request: memoryRequest,
        limit: Size.gibibytes(8),
      },
    },
    ...scoutRuntimeProbes(),
  };
}
