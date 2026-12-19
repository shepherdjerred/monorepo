#!/bin/sh
# Says so when a step routed to a RAM workspace failed because its workspace
# ran out of space, so the failure does not read as a test failure.
#
# Usage: ram-workspace-enospc.sh <exit status> [workspace]
#
# The pipeline generator runs this from an EXIT trap in Woodpecker's step
# script, only for workflows routed to a RAM workspace agent
# (packages/woodpecker-config-extension/src/pipeline/emit.ts). It prints one
# line to stderr when the step failed and the workspace is a zfspv-pool-ram
# dataset with under 1 GiB available, which is what df reports both at the
# workspace's 12Gi quota and when the pool itself is full. A claim the routing
# policy moved to NVMe is not a RAM dataset, so it prints nothing. It always
# exits 0, and the trap keeps the step's own status. df is bounded so a wedged
# filesystem cannot hold the step open.
#
# The pool name and quota are CI_RAM_POOL and CI_RAM_WORKSPACE_VOLUME_SIZE in
# packages/homelab/src/cdk8s/src/misc/storage/storage-classes.ts.

set -eu

status="${1:?usage: ram-workspace-enospc.sh <exit status> [workspace]}"
workspace="${2:-/woodpecker}"
[ "$status" != 0 ] || exit 0

df_line="$(timeout 5 df -P "$workspace" | tail -n 1)"
# df -P: Filesystem 1024-blocks Used Available Capacity Mounted-on
read -r filesystem _blocks _used available _rest <<EOF
$df_line
EOF
case "$filesystem" in
  zfspv-pool-ram/*) ;;
  *) exit 0 ;;
esac
case "$available" in
  '' | *[!0-9]*) exit 0 ;;
esac
if [ "$available" -lt 1048576 ]; then
  echo "RAM workspace out of space: $((available / 1024)) MiB left on zfspv-pool-ram (workspace quota 12Gi). The step most likely failed with ENOSPC, not a test failure; CIRamPoolSpaceLow tracks the pool." >&2
fi
exit 0
