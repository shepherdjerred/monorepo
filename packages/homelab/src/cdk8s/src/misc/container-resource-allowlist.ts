/**
 * Containers that are deliberately BestEffort (no CPU/memory requests).
 *
 * Key format: "<workload-name>/<container-name>". Every entry needs a rationale.
 * Enforced both ways by src/container-resources.test.ts: containers missing
 * requests must be listed here, and stale entries fail the test.
 *
 * These are non-critical, evictable-by-design workloads. Under memory
 * pressure they are the correct first victims, ahead of
 * storage/GitOps/monitoring infra which carries explicit requests.
 */
export const BEST_EFFORT_CONTAINER_ALLOWLIST: ReadonlySet<string> = new Set();

/**
 * Containers with one intentionally omitted scheduling dimension.
 *
 * Plex reserves memory because that is its node-pressure risk, while retaining
 * its established request-free CPU burst policy. This is distinct from the
 * fully BestEffort containers above and is checked independently in synthesis.
 */
export const PARTIAL_REQUEST_CONTAINER_ALLOWLIST: ReadonlySet<string> = new Set(
  ["media-plex/main"],
);
