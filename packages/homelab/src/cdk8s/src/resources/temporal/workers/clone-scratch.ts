import { Size, type Chart } from "cdk8s";
import {
  type Container,
  Cpu,
  type Deployment,
  SeccompProfileType,
  Volume,
} from "cdk8s-plus-31";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };
import { ZfsSataVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-sata-volume.ts";

/**
 * One monorepo clone plus its root `bun install` measures 6.8 GiB, and
 * `git-backup-daily` writes a raw and a compressed bundle of a 5.7 GiB mirror,
 * so neither fits a memory-backed `/tmp`.
 */
const CLONE_SCRATCH_SIZE = Size.gibibytes(64);

/** Covers the measured 7-day peak RSS (repo-worker 3.50 GiB) plus headroom. */
const CLONE_WORKER_MEMORY_LIMIT = Size.gibibytes(6);

/**
 * Domain-worker props for a worker that clones the monorepo and runs Codex. The
 * reviewed Talos profile lets Codex use its sandbox while the worker stays
 * non-root and without capabilities.
 */
export function codexCloneWorker(claimName: string) {
  return {
    cloneScratchClaim: claimName,
    memoryLimit: CLONE_WORKER_MEMORY_LIMIT,
    sandboxSeccompProfile: `profiles/${promotionPolicy.selected}`,
  };
}

/**
 * A job can leave a directory that its owner may not write to, and nothing in
 * it can be deleted. Open those first. The first `find` changes a directory
 * before it goes into it, and never follows a link out of `/tmp`. Anything that
 * still cannot be deleted fails the init container.
 */
const EMPTY_TMP = String.raw`find /tmp -mindepth 1 -type d ! -perm -u=rwx -exec chmod u+rwx {} \; && find /tmp -mindepth 1 -delete`;

/**
 * Mount a disposable claim at `/tmp`, on the HDD pool so clone and install
 * writes do not wear the NVMe pool. The claim outlives the pod, so an init
 * container empties it before the worker starts. That is safe only while one
 * pod uses the claim: one claim per worker, with the `Recreate` strategy.
 */
export function mountCloneScratch(
  chart: Chart,
  options: {
    deployment: Deployment;
    container: Container;
    image: string;
    claimName: string;
  },
): void {
  const { deployment, container, image, claimName } = options;
  const { claim } = new ZfsSataVolume(chart, claimName, {
    storage: CLONE_SCRATCH_SIZE,
  });
  // zfs-hdd binds on first consumer, so apply the claim in its worker's wave.
  claim.metadata.addAnnotation("argocd.argoproj.io/sync-wave", "3");
  const volume = Volume.fromPersistentVolumeClaim(
    chart,
    `${claimName}-volume`,
    claim,
  );
  container.mount("/tmp", volume);
  deployment.addInitContainer({
    name: "empty-tmp",
    image,
    command: ["sh", "-c", EMPTY_TMP],
    securityContext: {
      user: 1000,
      group: 1000,
      ensureNonRoot: true,
      readOnlyRootFilesystem: true,
      allowPrivilegeEscalation: false,
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
    resources: {
      cpu: { request: Cpu.millis(50), limit: Cpu.millis(1000) },
      memory: { request: Size.mebibytes(32), limit: Size.mebibytes(256) },
    },
    volumeMounts: [{ path: "/tmp", volume }],
  });
}
