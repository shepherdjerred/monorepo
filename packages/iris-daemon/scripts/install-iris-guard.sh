#!/usr/bin/env bash
# Installs iris-guard: a service with its own macOS user that holds Iris's
# Minecraft, Discord, forum and Home Assistant credentials.
#
#   sudo bash install-iris-guard.sh              install, and move the credentials in
#   sudo bash install-iris-guard.sh set <NAME>   replace one credential (reads it hidden)
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root: sudo bash ${0}" >&2
  exit 1
fi

GUARD_USER="_irisguard"
STATE_DIR="/private/var/lib/iris-guard"
SECRETS_DIR="${STATE_DIR}/secrets"
ROOT_DIR="/usr/local/libexec/iris-guard"
VAULT_TOKEN="/private/var/lib/iris-vault/broker.token"
LABEL="com.jerred.iris-guard"
PLIST_PATH="/Library/LaunchDaemons/${LABEL}.plist"
NAMES=(HA_URL HA_TOKEN MC_BRIDGE_TOKEN STORM_FORUM_API_KEY DISCORD_STORM_BOT_TOKEN DISCORD_ME_USER_TOKEN)
KUBECONFIG_NAME="mc-harness.kubeconfig"

is_known() {
  local name
  for name in "${NAMES[@]}"; do
    [[ "${name}" == "$1" ]] && return 0
  done
  return 1
}

# Replaces one line in the guard's env file. The value never reaches argv.
store_secret() {
  local name="$1" value="$2" next
  next="$(mktemp "${SECRETS_DIR}/env.XXXXXX")"
  if [[ -f "${SECRETS_DIR}/env" ]]; then
    grep -v "^${name}=" "${SECRETS_DIR}/env" >"${next}" || [[ $? -eq 1 ]]
  fi
  printf '%s=%s\n' "${name}" "${value}" >>"${next}"
  chown "${GUARD_USER}:${GUARD_USER}" "${next}"
  chmod 600 "${next}"
  mv -f "${next}" "${SECRETS_DIR}/env"
}

ask_secret() {
  local name="$1" value
  read -rsp "${name} (hidden, Enter to skip): " value </dev/tty
  echo
  if [[ -n "${value}" ]]; then
    store_secret "${name}" "${value}"
  fi
}

umask 077

if [[ "${1:-}" == "set" ]]; then
  if ! is_known "${2:-}"; then
    echo "Usage: sudo bash ${0} set <${NAMES[*]}>" >&2
    exit 2
  fi
  ask_secret "$2"
  launchctl kickstart -k "system/${LABEL}"
  exit 0
fi

OPERATOR_USER="${IRIS_OPERATOR_USER:-${SUDO_USER:-}}"
if [[ -z "${OPERATOR_USER}" || "${OPERATOR_USER}" == "root" ]]; then
  echo "Set IRIS_OPERATOR_USER or invoke via sudo as the operator user." >&2
  exit 1
fi
OPERATOR_HOME="$(dscl . -read "/Users/${OPERATOR_USER}" NFSHomeDirectory | awk '{print $2}')"
IRIS_SECRETS="${OPERATOR_HOME}/.iris/secrets"
STAGED="${OPERATOR_HOME}/.iris/app/iris-guard.tar.staged"
if [[ ! -f "${STAGED}" || -L "${STAGED}" ]]; then
  echo "No staged release (or it is a symlink): ${STAGED}" >&2
  exit 1
fi
if [[ ! -s "${VAULT_TOKEN}" ]]; then
  echo "Install or upgrade iris-vault first." >&2
  exit 1
fi

# 1. The user: no login, no password, no groups of its own besides this one.
if ! dscl . -read "/Users/${GUARD_USER}" >/dev/null 2>&1; then
  USED_IDS="$(
    dscl . -list /Users UniqueID | awk '{print $2}'
    dscl . -list /Groups PrimaryGroupID | awk '{print $2}'
  )"
  GUARD_ID=""
  for candidate in $(seq 440 499); do
    if ! grep -qx "${candidate}" <<<"${USED_IDS}"; then
      GUARD_ID="${candidate}"
      break
    fi
  done
  if [[ -z "${GUARD_ID}" ]]; then
    echo "No free user ID between 440 and 499" >&2
    exit 1
  fi
  dscl . -create "/Groups/${GUARD_USER}"
  dscl . -create "/Groups/${GUARD_USER}" PrimaryGroupID "${GUARD_ID}"
  dscl . -create "/Users/${GUARD_USER}"
  dscl . -create "/Users/${GUARD_USER}" UniqueID "${GUARD_ID}"
  dscl . -create "/Users/${GUARD_USER}" PrimaryGroupID "${GUARD_ID}"
  dscl . -create "/Users/${GUARD_USER}" UserShell /usr/bin/false
  dscl . -create "/Users/${GUARD_USER}" NFSHomeDirectory "${STATE_DIR}"
  dscl . -create "/Users/${GUARD_USER}" RealName "Iris guard"
  dscl . -create "/Users/${GUARD_USER}" IsHidden 1
fi

# 2. Its folders. Others may pass through to the socket, and nothing else.
mkdir -p "${SECRETS_DIR}" "${STATE_DIR}/run" "${STATE_DIR}/work"
chown "${GUARD_USER}:${GUARD_USER}" "${STATE_DIR}" "${SECRETS_DIR}" "${STATE_DIR}/run" "${STATE_DIR}/work"
chmod 711 "${STATE_DIR}" "${STATE_DIR}/run"
chmod 700 "${SECRETS_DIR}" "${STATE_DIR}/work"

# 3. The release, owned by root so the guard can't change its own program.
mkdir -p "${ROOT_DIR}/releases"
chown -R root:wheel "${ROOT_DIR}"
chmod 755 /usr/local/libexec "${ROOT_DIR}" "${ROOT_DIR}/releases"
ARCHIVE="$(mktemp "${ROOT_DIR}/releases/install.XXXXXX")"
trap 'rm -f "${ARCHIVE}"' EXIT
cp "${STAGED}" "${ARCHIVE}"
SHA="$(shasum -a 256 "${ARCHIVE}" | awk '{print $1}')"
RELEASE="${ROOT_DIR}/releases/${SHA}"
rm -rf "${RELEASE:?}"
mkdir "${RELEASE}"
chmod 755 "${RELEASE}"
(umask 022 && tar --no-same-owner --no-same-permissions -xf "${ARCHIVE}" -C "${RELEASE}")
ln -sfn "releases/${SHA}" "${ROOT_DIR}/current"
ln -sfn "${ROOT_DIR}/current/app" "${STATE_DIR}/app"

# 4. Tokens: one between Iris and the guard, one between the guard and the vault.
if [[ ! -s "${SECRETS_DIR}/guard-token" ]]; then
  printf 'iv_guard_%s\n' "$(openssl rand -hex 32)" >"${SECRETS_DIR}/guard-token"
fi
cp "${VAULT_TOKEN}" "${SECRETS_DIR}/vault-token"

# 5. Copy the credentials. Iris keeps its own until the guard is healthy.
MOVED=()
touch "${SECRETS_DIR}/env"
for name in "${NAMES[@]}"; do
  value="$(sed -nE "s/^(export )?${name}=//p" "${IRIS_SECRETS}/env" | tail -n 1)"
  value="${value#\"}"
  value="${value%\"}"
  if [[ -n "${value}" ]]; then
    store_secret "${name}" "${value}"
    MOVED+=("${name}")
  elif ! grep -q "^${name}=" "${SECRETS_DIR}/env"; then
    ask_secret "${name}"
  fi
done
if [[ -f "${IRIS_SECRETS}/${KUBECONFIG_NAME}" ]]; then
  cp "${IRIS_SECRETS}/${KUBECONFIG_NAME}" "${SECRETS_DIR}/${KUBECONFIG_NAME}"
fi
chown -R "${GUARD_USER}:${GUARD_USER}" "${SECRETS_DIR}"
chmod 600 "${SECRETS_DIR}"/*

cat >"${PLIST_PATH}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>UserName</key>
  <string>${GUARD_USER}</string>
  <key>GroupName</key>
  <string>${GUARD_USER}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${ROOT_DIR}/current/iris-guard</string>
    <string>serve</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${STATE_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${STATE_DIR}</string>
    <key>PATH</key>
    <string>${ROOT_DIR}/current/app/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${STATE_DIR}/guard.log</string>
  <key>StandardErrorPath</key>
  <string>${STATE_DIR}/guard.log</string>
</dict>
</plist>
PLIST
chown root:wheel "${PLIST_PATH}"
chmod 644 "${PLIST_PATH}"

# The vault opens the guard's socket when it starts and finds the guard's user.
launchctl kickstart -k system/com.jerred.iris-vault
if launchctl print "system/${LABEL}" >/dev/null 2>&1; then
  launchctl bootout "system/${LABEL}"
fi
for _ in $(seq 1 20); do
  launchctl print "system/${LABEL}" >/dev/null 2>&1 || break
  sleep 0.25
done
rm -f "${STATE_DIR}/run/guard.sock"
launchctl bootstrap system "${PLIST_PATH}"
for _ in $(seq 1 60); do
  [[ -S "${STATE_DIR}/run/guard.sock" ]] && break
  sleep 0.25
done
if ! "${ROOT_DIR}/current/iris-guard" health; then
  echo "iris-guard did not start; see ${STATE_DIR}/guard.log. Iris still has its credentials." >&2
  exit 1
fi

# 6. Only now does Iris lose them. Its token makes it use the guard.
install -o "${OPERATOR_USER}" -g staff -m 600 "${SECRETS_DIR}/guard-token" "${IRIS_SECRETS}/guard-token"
NEXT_ENV="$(mktemp "${IRIS_SECRETS}/env.XXXXXX")"
cp "${IRIS_SECRETS}/env" "${NEXT_ENV}"
for name in ${MOVED[@]+"${MOVED[@]}"}; do
  sed -i '' -E "/^(export )?${name}=/d" "${NEXT_ENV}"
done
chown "${OPERATOR_USER}:staff" "${NEXT_ENV}"
chmod 600 "${NEXT_ENV}"
mv -f "${NEXT_ENV}" "${IRIS_SECRETS}/env"
rm -f "${IRIS_SECRETS}/${KUBECONFIG_NAME}"
echo "iris-guard is running and holds: ${MOVED[*]:-nothing new} and the Minecraft kubeconfig."
