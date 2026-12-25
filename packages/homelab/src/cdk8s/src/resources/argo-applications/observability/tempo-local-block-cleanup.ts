import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/** The only directory the cleanup may remove. */
const LOCAL_BLOCKS_DIRECTORY = "/var/tempo/traces/single-tenant";

/**
 * One-time removal of the trace blocks Tempo left on its volume when block
 * storage moved to S3 (#6844). Tempo no longer reads them and nothing expires
 * them. Remove this file and its use once the pod logs "removed".
 *
 * The script deletes only when every check gives a positive answer: the path is
 * exactly the real directory above, it holds only Tempo's two index files and 1
 * to 334 blocks (the number reviewed), and no file changed for 24 hours. A check
 * that fails to run is a refusal. It always exits 0, so a refusal never keeps
 * Tempo down.
 */
const CLEANUP_SCRIPT = `set -u
target=${LOCAL_BLOCKS_DIRECTORY}
say() { echo "local block cleanup: $1"; }
refuse() { say "REFUSED, $1"; exit 0; }
if [ ! -e "$target" ] && [ ! -L "$target" ]; then say "nothing to remove"; exit 0; fi
resolved=$(readlink -f "$target") || refuse "path cannot be resolved"
if [ "$resolved" = "${LOCAL_BLOCKS_DIRECTORY}" ] && [ -d "$target" ]; then :; else
  refuse "path resolves to $resolved"
fi
entries=$(ls -A "$target") || refuse "directory cannot be listed"
blocks=0
set -f
IFS='
'
for name in $entries; do
  case "$name" in
    index.json.gz | index.pb.zst) ;;
    *[!0-9a-f-]*) refuse "unexpected entry: $name" ;;
    ????????-????-????-????-????????????) blocks=$((blocks + 1)) ;;
    *) refuse "unexpected entry: $name" ;;
  esac
done
if [ "$blocks" -ge 1 ] && [ "$blocks" -le 334 ]; then :; else
  refuse "found $blocks blocks, expected 1 to 334"
fi
recent=$(find "$target" -type f -mmin -1440) || refuse "file ages cannot be read"
if [ "$recent" = "" ]; then :; else refuse "a file changed in the last 24 hours"; fi
rm -rf ${LOCAL_BLOCKS_DIRECTORY} || { say "FAILED, some files remain"; exit 0; }
say "removed $blocks blocks"
`;

export const tempoLocalBlockCleanup = {
  name: "remove-local-trace-blocks",
  image: `docker.io/library/busybox:${versions["library/busybox"]}`,
  command: ["/bin/sh", "-c", CLEANUP_SCRIPT],
  securityContext: {
    runAsNonRoot: true,
    runAsUser: 10_001,
    runAsGroup: 10_001,
    readOnlyRootFilesystem: true,
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    seccompProfile: { type: "RuntimeDefault" },
  },
  resources: {
    requests: { cpu: "10m", memory: "16Mi" },
    limits: { memory: "64Mi" },
  },
  volumeMounts: [{ name: "storage", mountPath: "/var/tempo" }],
};
