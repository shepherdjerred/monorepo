#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root: sudo bash ${0}" >&2
  exit 1
fi

OPERATOR_USER="${IRIS_OPERATOR_USER:-${SUDO_USER:-}}"
if [[ -z "${OPERATOR_USER}" || "${OPERATOR_USER}" == "root" ]]; then
  echo "Set IRIS_OPERATOR_USER or invoke via sudo as the operator user." >&2
  exit 1
fi
OPERATOR_HOME="$(dscl . -read "/Users/${OPERATOR_USER}" NFSHomeDirectory | awk '{print $2}')"
if [[ -z "${OPERATOR_HOME}" ]]; then
  echo "Could not resolve home directory for operator user: ${OPERATOR_USER}" >&2
  exit 1
fi
STAGED_BIN="${OPERATOR_HOME}/.iris/app/iris-vault.staged"
TARGET_BIN="/usr/local/libexec/iris-vault"
UPGRADE_BIN="/usr/local/libexec/iris-vault-upgrade"
STATE_DIR="/var/lib/iris-vault"
RUN_DIR="/private/var/run/iris-vault"
PLIST_PATH="/Library/LaunchDaemons/com.jerred.iris-vault.plist"
RP_ID="${IRIS_VAULT_RP_ID:-jobs.tailnet-1a49.ts.net}"
OPERATOR_LOGIN="${IRIS_VAULT_OPERATOR_LOGIN:-}"
if [[ -z "${OPERATOR_LOGIN}" && -f "${OPERATOR_HOME}/.iris/secrets/env" ]]; then
  OPERATOR_LOGIN="$(awk -F= '/^[[:space:]]*IRIS_OPERATOR_LOGINS[[:space:]]*=/{sub(/^[^=]*=/, ""); gsub(/^["'\''[:space:]]+|["'\''[:space:]]+$/, ""); split($0, a, ","); gsub(/^[[:space:]]+|[[:space:]]+$/, "", a[1]); print a[1]; exit}' "${OPERATOR_HOME}/.iris/secrets/env")"
fi
if [[ -z "${OPERATOR_LOGIN}" ]]; then
  echo "Set IRIS_VAULT_OPERATOR_LOGIN or configure IRIS_OPERATOR_LOGINS in ${OPERATOR_HOME}/.iris/secrets/env." >&2
  exit 1
fi

if [[ ! -f "${STAGED_BIN}" || -L "${STAGED_BIN}" ]]; then
  echo "Staged iris-vault binary not found (or is symlink): ${STAGED_BIN}" >&2
  exit 1
fi

umask 077
mkdir -p /usr/local/libexec "${STATE_DIR}" "${RUN_DIR}"
chown root:wheel "${STATE_DIR}" "${RUN_DIR}"
chmod 700 "${STATE_DIR}"
chmod 755 "${RUN_DIR}"

ensure_token_file() {
  local file_path="$1"
  local prefix="$2"
  if [[ ! -s "${file_path}" ]]; then
    printf '%s_%s\n' "${prefix}" "$(openssl rand -hex 32)" >"${file_path}"
  fi
  chown root:wheel "${file_path}"
  chmod 600 "${file_path}"
}

if [[ ! -s "${STATE_DIR}/master.key" ]]; then
  openssl rand -base64 32 >"${STATE_DIR}/master.key"
fi
chown root:wheel "${STATE_DIR}/master.key"
chmod 600 "${STATE_DIR}/master.key"

ensure_token_file "${STATE_DIR}/browser-fill.token" "iv_browser"
ensure_token_file "${STATE_DIR}/broker.token" "iv_broker"

# Provision jerred-readable 0600 copies for browser daemon + iris-daemon broker
mkdir -p "${OPERATOR_HOME}/.iris/secrets" "${OPERATOR_HOME}/.toolkit/browser"
chown "${OPERATOR_USER}:staff" "${OPERATOR_HOME}/.iris/secrets" "${OPERATOR_HOME}/.toolkit/browser"
chmod 700 "${OPERATOR_HOME}/.iris/secrets"

cp "${STATE_DIR}/browser-fill.token" "${OPERATOR_HOME}/.iris/secrets/browser-vault-token"
cp "${STATE_DIR}/broker.token" "${OPERATOR_HOME}/.iris/secrets/broker-vault-token"
chown "${OPERATOR_USER}:staff" \
  "${OPERATOR_HOME}/.iris/secrets/browser-vault-token" \
  "${OPERATOR_HOME}/.iris/secrets/broker-vault-token"
chmod 600 \
  "${OPERATOR_HOME}/.iris/secrets/browser-vault-token" \
  "${OPERATOR_HOME}/.iris/secrets/broker-vault-token"

cat >"${OPERATOR_HOME}/.toolkit/browser/vault.json" <<JSON
{
  "fillSocketPath": "${RUN_DIR}/fill.sock",
  "tokenPath": "${OPERATOR_HOME}/.iris/secrets/browser-vault-token"
}
JSON
chown "${OPERATOR_USER}:staff" "${OPERATOR_HOME}/.toolkit/browser/vault.json"
chmod 600 "${OPERATOR_HOME}/.toolkit/browser/vault.json"

install -o root -g wheel -m 755 "${STAGED_BIN}" "${TARGET_BIN}"

# Install SHA-256-verifying root upgrade helper for future deploy-jobs updates
{
  cat <<'UPGRADE_HEAD'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Must run as root" >&2
  exit 1
fi
EXPECTED_SHA="${1:-}"
if [[ ! "${EXPECTED_SHA}" =~ ^[0-9a-f]{64}$ ]]; then
  echo "Usage: sudo /usr/local/libexec/iris-vault-upgrade <64-hex-sha256>" >&2
  exit 2
fi
UPGRADE_HEAD
  printf 'STAGED="%s/.iris/app/iris-vault.staged"\n' "${OPERATOR_HOME}"
  cat <<'UPGRADE_TAIL'
if [[ ! -f "${STAGED}" || -L "${STAGED}" ]]; then
  echo "Invalid staged binary: ${STAGED}" >&2
  exit 1
fi
ACTUAL_SHA="$(shasum -a 256 "${STAGED}" | awk '{print $1}')"
if [[ "${ACTUAL_SHA}" != "${EXPECTED_SHA}" ]]; then
  echo "SHA-256 mismatch! expected=${EXPECTED_SHA} actual=${ACTUAL_SHA}" >&2
  exit 1
fi
TMP_BIN="/usr/local/libexec/iris-vault.new.$$"
install -o root -g wheel -m 755 "${STAGED}" "${TMP_BIN}"
mv -f "${TMP_BIN}" /usr/local/libexec/iris-vault
launchctl kickstart -k system/com.jerred.iris-vault
echo "Upgraded /usr/local/libexec/iris-vault (${ACTUAL_SHA}) cleanly."
UPGRADE_TAIL
} >"${UPGRADE_BIN}"
chown root:wheel "${UPGRADE_BIN}"
chmod 755 "${UPGRADE_BIN}"

cat >"${PLIST_PATH}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.jerred.iris-vault</string>
  <key>ProgramArguments</key>
  <array>
    <string>${TARGET_BIN}</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>IRIS_VAULT_STATE_DIR</key>
    <string>${STATE_DIR}</string>
    <key>IRIS_VAULT_RUN_DIR</key>
    <string>${RUN_DIR}</string>
    <key>IRIS_VAULT_RP_ID</key>
    <string>${RP_ID}</string>
    <key>IRIS_VAULT_ORIGIN</key>
    <string>https://${RP_ID}:8445</string>
    <key>IRIS_VAULT_OPERATOR_LOGIN</key>
    <string>${OPERATOR_LOGIN}</string>
    <key>IRIS_PUBLIC_URL</key>
    <string>https://${RP_ID}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/iris-vault.out.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/iris-vault.err.log</string>
</dict>
</plist>
PLIST
chown root:wheel "${PLIST_PATH}"
chmod 644 "${PLIST_PATH}"

if launchctl print system/com.jerred.iris-vault >/dev/null 2>&1; then
  launchctl bootout system/com.jerred.iris-vault
  sleep 0.5
fi
launchctl bootstrap system "${PLIST_PATH}"
launchctl kickstart -k system/com.jerred.iris-vault

sleep 1
HEALTH="$("${TARGET_BIN}" health)"
echo "iris-vault running: ${HEALTH}"

export PATH="/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS:${PATH}"
tailscale serve --bg --https=443 http://127.0.0.1:8443
tailscale serve --bg --https=8443 http://127.0.0.1:8443
tailscale serve --bg --https=8444 http://127.0.0.1:8444
tailscale serve --bg --https=8445 "unix:${RUN_DIR}/web.sock"

if [[ "${HEALTH}" == *'"passkeys":0'* ]]; then
  echo ""
  "${TARGET_BIN}" bootstrap-token --ttl 15
fi
