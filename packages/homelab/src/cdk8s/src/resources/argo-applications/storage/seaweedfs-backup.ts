import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  ConfigMap,
  ContainerRestartPolicy,
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { DELIVERY_SITE_DIRECTORY } from "@shepherdjerred/homelab/scripts/seaweedfs-backup-policy.ts";

/**
 * The `backblaze-seaweedfs-backups` item (OpenTofu `backblaze` stack): a key
 * scoped to the Backblaze `seaweedfs-backups` bucket.
 */
export const BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM_ID =
  "backblaze-seaweedfs-backups";

/**
 * The `seaweedfs-backup-encryption` item: the generated rclone crypt
 * `password` and `salt` that encrypt every copy before it leaves the pod.
 * Losing them loses the encrypted backup.
 */
export const SEAWEEDFS_BACKUP_ENCRYPTION_ITEM_ID = "dj445jrlqdg4oh6jyuiowqwybm";

/** The S3 sink's client name, which the filer labels its subscriber metrics with. */
export const SEAWEEDFS_BACKUP_CLIENT = "backup_s3";

/**
 * Where the encrypting sidecar listens: loopback only, so the plaintext
 * stream never leaves the pod.
 */
const CRYPT_PORT = 18_080;
export const SEAWEEDFS_BACKUP_CRYPT_ADDRESS = `127.0.0.1:${String(CRYPT_PORT)}`;

/** The Backblaze bucket `filer.backup` copies to. */
export const SEAWEEDFS_BACKUP_BUCKET = "seaweedfs-backups";

/**
 * The key prefix of encrypted copies in `seaweedfs-backups`. Nothing current
 * is stored outside it.
 */
export const SEAWEEDFS_BACKUP_CRYPT_PREFIX = "crypt";

/**
 * Whole buckets `filer.backup` does not copy, with why each can be lost.
 * Other buckets are backed up, subject to path-specific exclusions.
 */
export const SEAWEEDFS_BACKUP_EXCLUDED_BUCKETS: Readonly<
  Record<string, string>
> = {
  "bazel-cache": "Retired Bazel remote build cache",
  "better-skill-capped": "Static site, rebuilt from the repository",
  "ci-handoff": "Ephemeral CI handoff data",
  clauderon: "Retired static site",
  cook: "Static site, rebuilt from the repository",
  "cross-compilers": "Static site, rebuilt from the repository",
  "glitter-boys-ppl": "Public asset, rebuilt from the repository",
  "landing-pages": "Static site, rebuilt from the repository",
  resume: "Static site, rebuilt from the repository",
  "scout-design-system": "Static site, rebuilt from the repository",
  "scout-frontend": "Static site, rebuilt from the repository",
  "scout-frontend-beta": "Static site, rebuilt from the repository",
  "sjer-red": "Static site, rebuilt from the repository",
  "statically-typed": "Static site, rebuilt from the repository",
  "stocks-sjer-red": "Static site, rebuilt from the repository",
  "streambot-voice-captures":
    "Ephemeral Streambot voice-path diagnostic captures (90-day lifecycle expiry; intentionally not backed up offsite)",
  "tempo-traces":
    "Short-lived Tempo trace blocks (~25 GiB/day; compactor-managed retention)",
  "test-engine":
    "CI test and eval artifacts; pull requests can write `runs/`, and the results live in Test Engine's database",
  "ts-mc": "Retired portal; objects expire after 90 days",
  "ts-mc-docs": "Static site, rebuilt from the repository",
  webring: "Static site, rebuilt from the repository",
  "wiki-sjer-red": "Static site, rebuilt from the repository",
};

/**
 * Excluded buckets already removed from the `seaweedfs` OpenTofu stack whose
 * historical `/buckets/<name>` entries still appear in the filer changelog and
 * would stall `filer.backup` replay on deleted volumes if not excluded.
 */
export const SEAWEEDFS_RETIRED_BACKUP_EXCLUDED_BUCKETS: ReadonlySet<string> =
  new Set(["bazel-cache"]);

/**
 * `filer.backup`'s sink: the encrypting sidecar on loopback. It serves the
 * Backblaze bucket's top-level directories as buckets, so the sink's bucket
 * is the `crypt` directory and each object lands in `seaweedfs-backups` as
 * `crypt/<bucket>/<key>.bin`, an rclone crypt file. (A directory exists once
 * it holds an object; the seed filled `crypt/`.) Deletes are mirrored, and
 * the bucket keeps a replaced or deleted object's previous version for 30
 * days. The sidecar checks no signature on loopback, so the sink's key is a
 * placeholder from the environment.
 */
export const SEAWEEDFS_BACKUP_REPLICATION_TOML = `[sink.s3]
enabled = true
bucket = "${SEAWEEDFS_BACKUP_CRYPT_PREFIX}"
region = "us-west-004"
endpoint = "http://${SEAWEEDFS_BACKUP_CRYPT_ADDRESS}"
directory = "/"
is_incremental = false
s3_force_path_style = true
# Always 16 MiB parts, not the source's chunk size: objects up to 156 GiB,
# with at most 2 parts (32 MiB) buffered per object across 12 concurrent objects
# (384 MiB total upload buffer ceiling).
keep_part_size = false
uploader_part_size = 16
uploader_max_upload_parts = 10000
uploader_concurrency = 2
`;

/** The filer `filer.backup` subscribes to: HTTP on 8888, gRPC on 18888. */
const FILER_HOST = "seaweedfs-filer-client";
const FILER_HTTP_PORT = 8888;
const FILER_GRPC_PORT = 18_888;
/** The volume servers, whose HTTP port serves the chunks `filer.backup` reads. */
const VOLUME_HTTP_PORT = 8080;

/** Objects `filer.backup` copies at once (`-concurrency`; upstream default 32). */
export const SEAWEEDFS_BACKUP_CONCURRENCY = 12;

/**
 * Runs before `weed filer.backup`, in the same container so it also runs when
 * the container restarts in place. `filer.backup` reads its checkpoint once at
 * start, and if that read fails (no DNS for the filer, gRPC unavailable) it
 * starts from 1970-01-01 and overwrites the saved checkpoint with the oldest
 * retained changelog entry, replaying months of history. So nothing starts
 * until the filer answers both its HTTP and gRPC ports. It never touches the
 * checkpoint; `weed` then resumes from it as before.
 */
export const SEAWEEDFS_BACKUP_WAIT_FOR_FILER = `filer=${FILER_HOST}
until curl -fsS -o /dev/null --max-time 5 "http://$filer:${String(FILER_HTTP_PORT)}/" &&
  nc -z -w 5 "$filer" ${String(FILER_GRPC_PORT)} &&
  nc -z -w 5 127.0.0.1 ${String(CRYPT_PORT)}; do
  echo "waiting for $filer to answer on ${String(FILER_HTTP_PORT)} and ${String(FILER_GRPC_PORT)}, and for the encrypting sidecar"
  sleep 5
done
exec /usr/bin/weed "$@"`;

/**
 * The encrypting sidecar: rclone `serve s3` over a `crypt` remote on
 * Backblaze's S3 API. crypt encrypts each object with XSalsa20-Poly1305 in
 * 64 KiB chunks under keys derived from the password and salt, so only
 * ciphertext and no key crosses Backblaze's classical-TLS link. rclone takes
 * crypt secrets obscured, so the plain ones are obscured here, in the
 * container, and never written anywhere.
 *
 * This single-replica Deployment is the sole writer to `crypt/`, so VFS
 * directory entries are cached for 6 hours (`--dir-cache-time 6h
 * --poll-interval 0`). Leaving `--dir-cache-time` at its 5m default causes
 * rclone's VFS to re-list `""` and `crypt/` via Backblaze B2's paginated
 * `ListObjectsV2` (~12.5s/page across empty pages, ~3 minutes per refresh)
 * while holding `Dir.mu`, stalling all concurrent backup writes; caching for
 * 8760h held every subdirectory listing in RAM indefinitely and OOM-killed
 * the sidecar at 1 GiB. `--use-mmap` returns freed upload chunk buffers to the
 * OS immediately instead of retaining them in Go's heap.
 */
export const SEAWEEDFS_BACKUP_CRYPT_SCRIPT = `set -eu
RCLONE_CONFIG_CRYPT_PASSWORD="$(printf '%s' "$CRYPT_PASSWORD" | rclone obscure -)"
RCLONE_CONFIG_CRYPT_PASSWORD2="$(printf '%s' "$CRYPT_SALT" | rclone obscure -)"
export RCLONE_CONFIG_CRYPT_PASSWORD RCLONE_CONFIG_CRYPT_PASSWORD2
unset CRYPT_PASSWORD CRYPT_SALT
exec rclone serve s3 crypt: --addr ${SEAWEEDFS_BACKUP_CRYPT_ADDRESS} --cache-dir /tmp/rclone --dir-cache-time 6h --poll-interval 0 --use-mmap`;

/**
 * Copies SeaweedFS objects to Backblaze as they change. `filer.backup`
 * follows the filer's metadata stream from a checkpoint the filer stores, so
 * a restart resumes where it stopped. One replica: two would race on that
 * checkpoint.
 *
 * Only the encrypting sidecar holds the Backblaze key and the crypt keys;
 * `filer.backup` reaches it on loopback.
 *
 * Backblaze was seeded once with `-initialSnapshot`, which walks the live tree
 * before subscribing and saves the walk's start as the checkpoint. It is not
 * set here: it re-walks on every start, and any failed upload restarts the
 * walk. The `crypt/` prefix was seeded with `rclone copy` from the SeaweedFS
 * S3 gateway through the same crypt configuration.
 */
export function createSeaweedfsBackup(chart: Chart): Deployment {
  const credentials = onePasswordSecret(
    chart,
    "seaweedfs-backup-credentials-onepassword",
    BACKBLAZE_SEAWEEDFS_BACKUPS_ITEM_ID,
    { name: "seaweedfs-backup-backblaze", namespace: "seaweedfs" },
  );
  const secret = Secret.fromSecretName(
    chart,
    "seaweedfs-backup-credentials-secret",
    credentials.name,
  );
  const encryption = onePasswordSecret(
    chart,
    "seaweedfs-backup-encryption-onepassword",
    SEAWEEDFS_BACKUP_ENCRYPTION_ITEM_ID,
    { name: "seaweedfs-backup-encryption", namespace: "seaweedfs" },
  );
  const encryptionSecret = Secret.fromSecretName(
    chart,
    "seaweedfs-backup-encryption-secret",
    encryption.name,
  );

  const config = new ConfigMap(chart, "seaweedfs-backup-config", {
    metadata: { name: "seaweedfs-backup-config", namespace: "seaweedfs" },
    data: { "replication.toml": SEAWEEDFS_BACKUP_REPLICATION_TOML },
  });

  const deployment = new Deployment(chart, "seaweedfs-backup", {
    metadata: {
      name: "seaweedfs-backup",
      namespace: "seaweedfs",
      labels: { app: "seaweedfs-backup" },
    },
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    dockerRegistryAuth: Secret.fromSecretName(
      chart,
      "seaweedfs-backup-pull-secret",
      "dockerhub-pull-seaweedfs",
    ),
  });
  deployment.podMetadata.addAnnotation(
    "checksum/config",
    new Bun.CryptoHasher("sha256")
      .update(SEAWEEDFS_BACKUP_REPLICATION_TOML)
      .digest("hex"),
  );

  const excludedPaths = [
    ...Object.keys(SEAWEEDFS_BACKUP_EXCLUDED_BUCKETS).map(
      (bucket) => `/buckets/${bucket}`,
    ),
    // Keep local rollbacks. After total loss republish sites from recorded
    // source through Delivery. All other Delivery artifacts still replicate.
    DELIVERY_SITE_DIRECTORY,
  ].toSorted();
  const container = deployment.addContainer({
    name: "filer-backup",
    image: `chrislusf/seaweedfs:${versions["chrislusf/seaweedfs"]}`,
    // `sh -c <script> <$0> <args...>`: the args are `weed`'s.
    command: ["/bin/sh", "-c", SEAWEEDFS_BACKUP_WAIT_FOR_FILER, "filer-backup"],
    args: [
      "filer.backup",
      `-filer=${FILER_HOST}:${String(FILER_HTTP_PORT)}`,
      "-filerPath=/buckets",
      `-filerExcludePaths=${excludedPaths.join(",")}`,
      `-concurrency=${String(SEAWEEDFS_BACKUP_CONCURRENCY)}`,
      "-doDeleteFiles",
    ],
    // The sink signs with a static key or the SDK's credential chain; the
    // loopback sidecar checks no signature, so this names the pod-local
    // endpoint rather than guarding it.
    envVariables: {
      WEED_SINK_S3_AWS_ACCESS_KEY_ID: EnvValue.fromValue("loopback"),
      WEED_SINK_S3_AWS_SECRET_ACCESS_KEY: EnvValue.fromValue("loopback"),
    },
    securityContext: restrictedContainer(1000),
    // Twelve concurrent objects with two 16 MiB parts each can buffer up to
    // 384 MiB within the 2 GiB limit. The old defaults allowed an 8 GiB buffer
    // budget, and a replay of a month of changes OOMed at the 2 GiB limit. The
    // memory request is based on the 14-day p95 RSS through 2026-11-08 (0.37 GiB).
    // The admission webhook scales live requests by its overcommit annotation.
    resources: {
      cpu: { request: Cpu.millis(500), limit: Cpu.millis(4000) },
      memory: { request: Size.mebibytes(384), limit: Size.mebibytes(2048) },
    },
  });
  const configVolume = Volume.fromConfigMap(
    chart,
    "seaweedfs-backup-config-volume",
    config,
  );
  deployment.addVolume(configVolume);
  container.mount("/etc/seaweedfs", configVolume, { readOnly: true });
  const tmp = Volume.fromEmptyDir(chart, "seaweedfs-backup-tmp", "tmp");
  deployment.addVolume(tmp);
  container.mount("/tmp", tmp);

  // Starts before filer.backup and runs until it stops. Out-of-order parts and
  // S3 backend chunks can each buffer up to two 16 MiB parts per object, for
  // 768 MiB across 12 objects. The sidecar runs with a 2 GiB memory limit,
  // GOMEMLIMIT for the Go runtime, and `--use-mmap` for upload buffers.
  deployment.addInitContainer({
    name: "encrypt",
    image: `rclone/rclone:${versions["rclone/rclone"]}`,
    restartPolicy: ContainerRestartPolicy.ALWAYS,
    command: ["/bin/sh", "-c", SEAWEEDFS_BACKUP_CRYPT_SCRIPT],
    envVariables: {
      RCLONE_CONFIG_B2_TYPE: EnvValue.fromValue("s3"),
      RCLONE_CONFIG_B2_PROVIDER: EnvValue.fromValue("Other"),
      RCLONE_CONFIG_B2_ENDPOINT: EnvValue.fromValue(
        "https://s3.us-west-004.backblazeb2.com",
      ),
      RCLONE_CONFIG_B2_REGION: EnvValue.fromValue("us-west-004"),
      RCLONE_CONFIG_B2_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret,
        key: "B2_ACCESS_KEY_ID",
      }),
      RCLONE_CONFIG_B2_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret,
        key: "B2_SECRET_ACCESS_KEY",
      }),
      // The key is scoped to one bucket and cannot create or list buckets.
      RCLONE_CONFIG_B2_NO_CHECK_BUCKET: EnvValue.fromValue("true"),
      // A multipart copy streams with unknown size: 16 MiB chunks allow
      // 156 GiB, the sink's own ceiling.
      RCLONE_CONFIG_B2_CHUNK_SIZE: EnvValue.fromValue("16M"),
      RCLONE_CONFIG_B2_UPLOAD_CONCURRENCY: EnvValue.fromValue("2"),
      GOMEMLIMIT: EnvValue.fromValue("1536MiB"),
      RCLONE_CONFIG_CRYPT_TYPE: EnvValue.fromValue("crypt"),
      // The bucket itself: the key cannot list buckets, which serving the
      // account root would need.
      RCLONE_CONFIG_CRYPT_REMOTE: EnvValue.fromValue(
        `b2:${SEAWEEDFS_BACKUP_BUCKET}`,
      ),
      // Contents only: keys stay readable so objects map 1:1 to SeaweedFS.
      RCLONE_CONFIG_CRYPT_FILENAME_ENCRYPTION: EnvValue.fromValue("off"),
      RCLONE_CONFIG_CRYPT_DIRECTORY_NAME_ENCRYPTION:
        EnvValue.fromValue("false"),
      CRYPT_PASSWORD: EnvValue.fromSecretValue({
        secret: encryptionSecret,
        key: "password",
      }),
      CRYPT_SALT: EnvValue.fromSecretValue({
        secret: encryptionSecret,
        key: "salt",
      }),
    },
    securityContext: restrictedContainer(1000),
    resources: {
      cpu: { request: Cpu.millis(250), limit: Cpu.millis(2000) },
      memory: { request: Size.mebibytes(512), limit: Size.mebibytes(2048) },
    },
    volumeMounts: [{ path: "/tmp", volume: tmp }],
  });

  // It follows the filer's metadata stream over gRPC and reads its KMS key
  // from the filer, reads chunks over HTTP from the volume servers the filer
  // names, and writes to Backblaze B2 over HTTPS. It serves nothing and
  // exposes no metrics: the filer reports its subscriber's progress.
  new KubeNetworkPolicy(chart, "seaweedfs-backup-netpol", {
    metadata: { name: "seaweedfs-backup-netpol", namespace: "seaweedfs" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        {
          to: [{ podSelector: { matchLabels: seaweedfsComponent("filer") } }],
          ports: [tcp(FILER_HTTP_PORT), tcp(FILER_GRPC_PORT)],
        },
        {
          to: [{ podSelector: { matchLabels: seaweedfsComponent("volume") } }],
          ports: [tcp(VOLUME_HTTP_PORT)],
        },
        externalHttpsEgressRule(),
      ],
    },
  });
  return deployment;
}

/** The labels of one component's pods in the upstream SeaweedFS chart. */
function seaweedfsComponent(component: string) {
  return {
    "app.kubernetes.io/name": "seaweedfs",
    "app.kubernetes.io/component": component,
  };
}
