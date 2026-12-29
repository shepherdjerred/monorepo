#!/bin/sh
set -eu

case "${TEMPORAL_WORKER_ROLE:-}" in
  workflows | delivery-workflows)
    if [ "${1:-}" = "bun" ] && [ "${2:-}" = "src/worker.ts" ]; then
      exec /usr/local/bin/temporal-workflow-worker
    fi
    ;;
esac

exec "$@"
