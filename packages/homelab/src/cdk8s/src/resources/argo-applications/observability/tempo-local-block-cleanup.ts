import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/** The only directory the cleanup may remove. */
const LOCAL_BLOCKS_DIRECTORY = "/var/tempo/traces/single-tenant";

/**
 * One-time removal of the trace blocks Tempo left on its volume when block
 * storage moved to S3 (#6844). Tempo no longer reads them and nothing expires
 * them. Remove this file and its use once the pod logs "removed".
 *
 * The script refuses, and deletes nothing, unless the path is exactly the real
 * directory above, holds only Tempo's two index files and at most the 334
 * blocks that were reviewed, and has had no file change for 24 hours. It always exits 0, so a refusal never
 * keeps Tempo down.
 */
const CLEANUP_SCRIPT = `set -u
target=${LOCAL_BLOCKS_DIRECTORY}
say() { echo "local block cleanup: $1"; }
if [ ! -e "$target" ] && [ ! -L "$target" ]; then say "nothing to remove"; exit 0; fi
resolved=$(readlink -f "$target") || { say "REFUSED, path cannot be resolved"; exit 0; }
if [ "$resolved" != "${LOCAL_BLOCKS_DIRECTORY}" ] || [ ! -d "$target" ]; then
  say "REFUSED, path resolves to $resolved"; exit 0
fi
entries=$(ls -A "$target") || { say "REFUSED, directory cannot be listed"; exit 0; }
other=$(echo "$entries" | grep -vE "^([0-9a-f]{8}-[0-9a-f-]{27}|index[.]json[.]gz|index[.]pb[.]zst)$")
if [ -n "$other" ]; then say "REFUSED, unexpected entry: $other"; exit 0; fi
blocks=$(echo "$entries" | grep -vc "^index")
if [ "$blocks" -gt 334 ]; then say "REFUSED, found $blocks blocks, expected at most 334"; exit 0; fi
recent=$(find "$target" -type f -mmin -1440) || { say "REFUSED, file ages cannot be read"; exit 0; }
if [ -n "$recent" ]; then say "REFUSED, a file changed in the last 24 hours"; exit 0; fi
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
