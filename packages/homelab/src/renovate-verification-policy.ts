export const RENOVATE_VERIFICATION_NAMESPACE = "renovate-verification";
export const RENOVATE_VERIFICATION_SERVICE_ACCOUNT = "renovate-verifier";
export const RENOVATE_VERIFICATION_PULL_SECRET = `dockerhub-pull-${RENOVATE_VERIFICATION_NAMESPACE}`;
export const RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT = "temporal-infra-worker";
export const RENOVATE_VERIFICATION_JOB_PREFIX = "renovate-verify-";
export const RENOVATE_VERIFICATION_JOB_NAME_PATTERN = `^${RENOVATE_VERIFICATION_JOB_PREFIX}[a-f0-9]{32}$`;
export const RENOVATE_VERIFICATION_WORKLOAD_LABEL =
  "renovate.shepherdjerred.com/verify";
export const RENOVATE_VERIFICATION_IMAGE_PATTERN =
  "^docker[.]io/shepherdjerred/temporal-worker@sha256:[a-f0-9]{64}$";
export const RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS = 2700;
export const RENOVATE_VERIFICATION_JOB_TTL_SECONDS = 3600;
export const RENOVATE_VERIFICATION_MAX_REQUEST_BYTES = 768 * 1024;
export const RENOVATE_VERIFICATION_REQUEST_FILE = "request.json";
export const RENOVATE_VERIFICATION_CONTAINERS = {
  fetch: "fetch",
  seal: "seal-network",
  verify: "verify",
} as const;
export const RENOVATE_VERIFICATION_RUNNER =
  "/app/packages/temporal/src/activities/renovate/native-verification/runner.ts";
export const RENOVATE_VERIFICATION_WORKING_DIR = "/app/packages/temporal";
export const RENOVATE_VERIFICATION_ACQUISITION_GIT_DIR = "/git";
export const RENOVATE_VERIFICATION_VOLUMES = {
  request: "request",
  workspace: "workspace",
  git: "git",
  cache: "cache",
  tmp: "tmp",
} as const;
// Offline verification copies the acquired cache into its writable workspace
// before installing dependencies and running repository checks there.
export const RENOVATE_VERIFICATION_VOLUME_SIZES = {
  workspace: "16Gi",
  git: "2Gi",
  cache: "8Gi",
  tmp: "128Mi",
} as const;
export const RENOVATE_VERIFICATION_MOUNTS = {
  fetch: [
    { name: "request", mountPath: "/request", readOnly: true },
    { name: "workspace", mountPath: "/workspace" },
    { name: "git", mountPath: RENOVATE_VERIFICATION_ACQUISITION_GIT_DIR },
    { name: "cache", mountPath: "/cache" },
  ],
  verify: [
    { name: "request", mountPath: "/request", readOnly: true },
    { name: "workspace", mountPath: "/workspace" },
    { name: "git", mountPath: "/workspace/monorepo/.git", readOnly: true },
    { name: "cache", mountPath: "/acquired-cache", readOnly: true },
    // Bun's --bun shim is created directly under /tmp, outside TMPDIR.
    { name: "tmp", mountPath: "/tmp" },
  ],
} as const;
// Guaranteed Pods keep their declared requests through Pod admission, so the
// Job and Pod validators can both require the same exact resource quantities.
export const RENOVATE_VERIFICATION_RESOURCES = {
  fetch: {
    requests: { cpu: "2", memory: "2Gi" },
    limits: { cpu: "2", memory: "2Gi" },
  },
  seal: {
    requests: { cpu: "50m", memory: "32Mi" },
    limits: { cpu: "50m", memory: "32Mi" },
  },
  verify: {
    requests: { cpu: "4", memory: "8Gi" },
    limits: { cpu: "4", memory: "8Gi" },
  },
} as const;

// This regular init runs after acquisition and must finish before any
// dependency or repository code can run. Each rule covers every IP protocol.
export const RENOVATE_VERIFICATION_SEAL_COMMAND = [
  "/bin/sh",
  "-ec",
  `export XTABLES_LOCKFILE=/dev/shm/renovate-xtables.lock
for firewall in iptables ip6tables; do
  "$firewall" -w -I OUTPUT 1 ! -o lo -j REJECT
  "$firewall" -w -C OUTPUT ! -o lo -j REJECT
done`,
] as const;
