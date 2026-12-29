#!/bin/sh
set -eu

if [ "${1:-}" = "bun" ] && [ "${2:-}" = "src/worker.ts" ]; then
  case "${TEMPORAL_WORKER_ROLE:-}" in
    workflows | delivery-workflows)
      exec /usr/local/bin/temporal-workflow-worker
      ;;
    *)
      if [ "${TEMPORAL_AOT_WORKER:-1}" != "0" ]; then
        exec /usr/local/bin/temporal-worker
      fi
      ;;
  esac
fi

exec "$@"
