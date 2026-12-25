#!/usr/bin/env bash
set -euo pipefail

if (($# == 0)); then
  echo "Usage: scripts/onepassword/with-service-account.sh <command> [args...]" >&2
  exit 2
fi

# ONEPASSWORD_SERVICE_ACCOUNT selects which enrolled Keychain token to use:
# unset (or "homelab") is the homelab vault read/write account; "tofu-reader"
# is the read-only account for OpenTofu plans of operator-only stacks.
case "${ONEPASSWORD_SERVICE_ACCOUNT:-homelab}" in
  homelab)
    keychain_service=monorepo-homelab-1password-service-account
    account_label=homelab
    ;;
  tofu-reader)
    keychain_service=monorepo-homelab-tofu-reader-1password-service-account
    account_label="OpenTofu read-only"
    # An inherited token belongs to some other account; never let it stand in
    # for the selected one.
    if [[ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]]; then
      echo "ONEPASSWORD_SERVICE_ACCOUNT=tofu-reader reads its own Keychain token; unset the inherited OP_SERVICE_ACCOUNT_TOKEN first." >&2
      exit 1
    fi
    ;;
  *)
    echo "Unknown ONEPASSWORD_SERVICE_ACCOUNT: ${ONEPASSWORD_SERVICE_ACCOUNT}; expected homelab or tofu-reader." >&2
    exit 2
    ;;
esac

if [[ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]]; then
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "OP_SERVICE_ACCOUNT_TOKEN is required outside macOS." >&2
    exit 1
  fi

  if ! service_token="$(security find-generic-password \
    -a "$(id -un)" \
    -s "$keychain_service" \
    -w)"; then
    # Direct SSH sessions (such as Tailscale SSH) and processes left behind by
    # ended SSH logins run in launchd's Background session and see only the
    # System keychain. When this Mac's Herdr core is running in the GUI login
    # session, read the enrolled token there without auto-starting an SSH core.
    if search_list="$(security list-keychains)" && [[ "$search_list" != *login.keychain* ]]; then
      hc="${HERDR_CORE_BIN:-$HOME/.local/bin/herdr-core}"
      if [[ "${WITH_SERVICE_ACCOUNT_GUI_DELEGATED:-}" != "1" ]] \
        && [[ -x "$hc" ]] \
        && "$hc" server status --json >/dev/null; then
        service_token="$("$hc" exec \
          --env WITH_SERVICE_ACCOUNT_GUI_DELEGATED=1 \
          /usr/bin/security find-generic-password \
          -a "$(id -un)" \
          -s "$keychain_service" \
          -w)" || service_token=""
      fi
      if [[ -z "${service_token:-}" ]]; then
        echo "This process cannot see the login Keychain (launchd session: $(launchctl managername)), so the enrolled token looks missing; do not re-enroll." >&2
        echo "Run the command from a process in the GUI login session (or ensure com.jerred.herdr-core is running there). Direct SSH sessions (such as Tailscale SSH) and processes started by an SSH login stay outside the GUI session." >&2
        exit 1
      fi
    else
      echo "No $account_label 1Password service account token is available in Keychain." >&2
      exit 1
    fi
  fi
  if ((${#service_token} <= 128)); then
    echo "The Keychain token is incomplete; run the Swift enrollment helper." >&2
    exit 1
  fi
  export OP_SERVICE_ACCOUNT_TOKEN="$service_token"
  unset service_token
fi

# Record the command in toolkit's credential read log (never a value) so
# wrapper use shows up when attributing the shared 1Password daily budget.
log_wrapper_use() {
  local directory="$HOME/.toolkit/logs" command="${1##*/}" subcommand="${2:-}"
  [[ "$command" =~ ^[A-Za-z0-9._-]+$ ]] || command="?"
  [[ "$subcommand" =~ ^[a-z][a-z0-9-]*$ ]] || subcommand=""
  # Same daily file and 14-day retention as toolkit's fileReadLog. The log is
  # diagnostics: report a failure to write it, but run the command.
  local file
  file="$directory/credential-reads-$(date -u +%Y-%m-%d).jsonl"
  if ! { mkdir -p "$directory" \
    && printf '{"ts":"%s","host":"%s","runtime":"wrapper","command":"%s","ppid":%d,"name":"OP_SERVICE_ACCOUNT_TOKEN","backend":"wrapper","outcome":"ok"}\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$(hostname)" "$command${subcommand:+ $subcommand}" "$PPID" \
      >>"$file" \
    && find "$directory" -maxdepth 1 -name 'credential-reads-*.jsonl' -mtime +14 -delete; }; then
    echo "with-service-account.sh: could not write $file" >&2
  fi
}
log_wrapper_use "$@"

exec "$@"
