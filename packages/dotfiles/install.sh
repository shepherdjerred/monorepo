#!/bin/bash

set -Eeuo pipefail
# Enable xtrace only when TRACE=1
if [[ "${TRACE:-0}" == "1" ]]; then set -x; fi

export NONINTERACTIVE=1
export DEBIAN_FRONTEND=noninteractive
export APT_LISTCHANGES_FRONTEND=none

# --- logging helpers ---
timestamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
log_info() { printf "[%s] [INFO] %s\n" "$(timestamp)" "$*"; }
log_warn() { printf "[%s] [WARN] %s\n" "$(timestamp)" "$*" 1>&2; }
log_error() { printf "[%s] [ERROR] %s\n" "$(timestamp)" "$*" 1>&2; }
log_success() { printf "[%s] [OK] %s\n" "$(timestamp)" "$*"; }

# --- run metadata & diagnostics ---
START_TIME_EPOCH="$(date -u +%s)"
START_TIME_ISO="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
LOG_DIR="/var/lib/dotfiles"
LOG_FILE=""
STATUS_JSON=""
SYSTEM_INFO_FILE=""
LAST_ERROR_LINE=""
LAST_ERROR_CMD=""

# --- retry helper ---
retry() {
  local max_attempts="${1:-5}"
  shift || true
  local sleep_seconds="${1:-2}"
  shift || true
  local attempt=1
  while true; do
    if "$@"; then
      return 0
    fi
    if ((attempt >= max_attempts)); then
      log_error "Command failed after ${attempt} attempts: $*"
      return 1
    fi
    log_warn "Attempt ${attempt} failed for: $*; retrying in ${sleep_seconds}s"
    attempt=$((attempt + 1))
    sleep "${sleep_seconds}"
  done
}

# --- error trap ---
on_error() {
  local exit_code=$?
  local line_no=${BASH_LINENO[0]:-unknown}
  LAST_ERROR_LINE="${line_no}"
  LAST_ERROR_CMD="${BASH_COMMAND}"
  log_error "Exited with status ${exit_code} at line ${line_no}. Last command: ${BASH_COMMAND}"
}
trap on_error ERR

# Logging, run metadata, and diagnostics will be initialized after privilege escalation

# Idempotency marker: skip if a successful run already completed
INSTALL_MARKER="/var/lib/dotfiles/install_success"
if [ -f "$INSTALL_MARKER" ]; then
  log_info "Install script already completed successfully; skipping."
  exit 0
fi

# --- initialize logging to /var/lib/dotfiles ---
# Create log directory with sudo, then set ownership to current user
sudo mkdir -p "${LOG_DIR}"
sudo chown "$(id -u):$(id -g)" "${LOG_DIR}"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)$$"
LOG_FILE="${LOG_DIR}/install_${RUN_ID}.log"
STATUS_JSON="${LOG_DIR}/status_${RUN_ID}.json"
SYSTEM_INFO_FILE="${LOG_DIR}/system_info_${RUN_ID}.txt"

# Symlinks for convenience
ln -sfn "${LOG_FILE}" "${LOG_DIR}/install_latest.log"
ln -sfn "${STATUS_JSON}" "${LOG_DIR}/status_latest.json"

# Route stdout and stderr through tee to log file
exec > >(tee -a "${LOG_FILE}") 2>&1

# Improve xtrace formatting when enabled
if [[ "${TRACE:-0}" == "1" ]]; then
  # Prefix xtrace lines similarly to our logger with timestamp and TRACE tag
  export PS4='+ [$(date -u +%Y-%m-%dT%H:%M:%SZ)] [TRACE] ${BASH_SOURCE}:${LINENO}: '
  set -x
fi

log_info "Starting dotfiles install"

# Capture system info snapshot (avoid dumping sensitive envs)
{
  echo "==== SYSTEM INFO (${START_TIME_ISO}) ===="
  echo "Kernel: $(uname -a)"
  echo "OS release:"
  (cat /etc/os-release 2>/dev/null || true)
  echo
  echo "Users: $(id -a)"
  echo "Shell: ${SHELL:-unknown}"
  echo "PATH: ${PATH}"
  echo
  echo "Disk usage:"
  df -h 2>/dev/null || true
  echo
  echo "Memory:"
  free -h 2>/dev/null || true
  echo
  echo "Network:"
  (ip a 2>/dev/null || true)
  echo
  echo "Environment (safe subset):"
  env | grep -E '^(CI|CODESPACES|GITHUB|HOME|LANG|LC_|LOGNAME|PATH|PWD|SHELL|SHLVL|TERM|TZ|USER)=' || true
} >"${SYSTEM_INFO_FILE}" 2>/dev/null || true

# Write an initial status file; final status written on EXIT
write_status_json() {
  local final_status="$1" # "running", "success", or "error"
  local end_time_epoch
  end_time_epoch="$(date -u +%s)"
  local end_time_iso
  end_time_iso="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  local last_error_line_json
  local last_error_cmd_json
  if [ -n "${LAST_ERROR_LINE}" ]; then
    last_error_line_json=", \"last_error_line\": ${LAST_ERROR_LINE}"
  else
    last_error_line_json=""
  fi
  if [ -n "${LAST_ERROR_CMD}" ]; then
    # Escape backslashes and quotes in command for JSON
    local esc
    esc="$(printf '%s' "${LAST_ERROR_CMD}" | sed 's/\\/\\\\/g; s/\"/\\\"/g')"
    last_error_cmd_json=", \"last_error_command\": \"${esc}\""
  else
    last_error_cmd_json=""
  fi
  cat >"${STATUS_JSON}" <<EOF
{
  "run_id": "${RUN_ID}",
  "start_time_iso": "${START_TIME_ISO}",
  "start_time_epoch": ${START_TIME_EPOCH},
  "end_time_iso": "${end_time_iso}",
  "end_time_epoch": ${end_time_epoch},
  "status": "${final_status}",
  "log_file": "${LOG_FILE}",
  "system_info_file": "${SYSTEM_INFO_FILE}"${last_error_line_json}${last_error_cmd_json}
}
EOF
}

# Ensure status is written on any exit
on_exit_write_status() {
  local exit_code=$?
  if [ "$exit_code" -eq 0 ]; then
    write_status_json "success"
  else
    write_status_json "error"
  fi
}
trap on_exit_write_status EXIT

retry 5 3 sudo apt-get -yq update
retry 5 3 sudo apt-get -yq install build-essential procps curl file git \
  libssl-dev zlib1g-dev libbz2-dev libreadline-dev libsqlite3-dev \
  libffi-dev liblzma-dev libncursesw5-dev libicu-dev libkrb5-3 xz-utils tk-dev

# install linuxbrew
# Create .dockerenv to trick Homebrew into CI mode (skips some interactive prompts)
sudo touch /.dockerenv
# Renovate tracks this source commit in both bootstrap scripts.
HOMEBREW_INSTALL_COMMIT="fd85e9884c1263aa12486391775880304aedf65c"
HOMEBREW_INSTALL_SHA256="1a3e980f037257256f665a6dd3a67091d6f760e62459ea73c1bbd2e454c6530b"
tmpfile="$(mktemp)"
if retry 5 3 curl -fsSL "https://raw.githubusercontent.com/Homebrew/install/${HOMEBREW_INSTALL_COMMIT}/install.sh" -o "$tmpfile"; then
  if printf '%s  %s\n' "$HOMEBREW_INSTALL_SHA256" "$tmpfile" | sha256sum --check --status; then
    /bin/bash "$tmpfile" || log_warn "Homebrew install script encountered an error"
  else
    rm -f "$tmpfile"
    log_error "Homebrew install script checksum mismatch; refusing to execute"
    exit 1
  fi
else
  log_warn "Failed to download Homebrew install script"
fi
rm -f "$tmpfile"

(
  echo
  printf '%s\n' "eval \"\$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)\""
) >>~/.bashrc
eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"

if command -v brew >/dev/null 2>&1; then
  retry 5 3 brew install -q chezmoi
else
  log_error "brew not found after installation"
fi

# configure
# allow failure; codespaces won't have access to secrets
# Use local dotfiles if DOTFILES_LOCAL_PATH is set, otherwise clone from GitHub
if [ -n "${DOTFILES_LOCAL_PATH:-}" ] && [ -d "${DOTFILES_LOCAL_PATH}" ]; then
  log_info "Using local dotfiles from: ${DOTFILES_LOCAL_PATH}"
  if ! chezmoi init --source "${DOTFILES_LOCAL_PATH}" --apply --keep-going; then
    log_warn "chezmoi apply encountered errors; continuing because secrets may be unavailable"
  fi
else
  log_info "Cloning dotfiles from GitHub"
  mkdir -p "${HOME}/git"
  if [ -d "${HOME}/git/monorepo/.git" ]; then
    retry 3 5 git -C "${HOME}/git/monorepo" pull --ff-only
  else
    retry 3 5 git clone --depth 1 https://github.com/shepherdjerred/monorepo.git "${HOME}/git/monorepo"
  fi
  if ! chezmoi init --source "${HOME}/git/monorepo/packages/dotfiles" --apply --keep-going; then
    log_warn "chezmoi apply encountered errors; continuing because secrets may be unavailable"
  fi
fi

# install Brewfile
if command -v brew >/dev/null 2>&1; then
  # Homebrew refuses to load formulae from third-party taps until they are
  # trusted, which otherwise aborts the whole bundle (and every step below it).
  log_info "Trusting third-party Homebrew formulae"
  third_party_formulae=(
    "rsteube/tap/carapace"
  )
  for formula in "${third_party_formulae[@]}"; do
    tap="${formula%/*}"
    retry 3 5 brew tap "$tap"
    brew trust --formula "$formula"
  done

  (cd ~ && retry 3 5 brew bundle --file=.Brewfile)
else
  log_warn "Skipping brew bundle: brew not available"
fi

# install languages
if command -v mise >/dev/null 2>&1; then
  retry 3 5 mise install --yes
else
  log_warn "Skipping mise install: mise not available"
fi

# install fisher
if command -v fish >/dev/null 2>&1; then
  FISHER_COMMIT="8531fd88e71c97d1019307d2cfe808f6410ca179"
  FISHER_SHA256="3400180d25fe069ccb792efff76f7560a1e2faac5fcae943ce54a0d62ce33c36"
  fisher_script="$(mktemp)"
  retry 3 3 curl -fsSL "https://raw.githubusercontent.com/jorgebucaran/fisher/${FISHER_COMMIT}/functions/fisher.fish" -o "$fisher_script"
  if ! printf '%s  %s\n' "$FISHER_SHA256" "$fisher_script" | sha256sum --check --status; then
    rm -f "$fisher_script"
    log_error "Fisher bootstrap script checksum mismatch; refusing to execute"
    exit 1
  fi
  # $argv is expanded by fish, not bash.
  fish -c "source \"\$argv[1]\" && fisher install \"jorgebucaran/fisher@\$argv[2]\"" "$fisher_script" "$FISHER_COMMIT"
  rm -f "$fisher_script"
  chezmoi apply --force --exclude templates && fish -c "fisher update"
else
  log_warn "Skipping fisher install/update: fish not available"
fi

# Neovim: install plugins, LSP servers, and tree-sitter parsers
if command -v nvim >/dev/null 2>&1; then
  log_info "Installing Neovim plugins"
  nvim --headless "+Lazy! sync" +qa
  log_info "Installing tree-sitter parsers"
  nvim --headless "+lua require('config.treesitter').install():wait(900000)" +qa
  log_success "Neovim setup complete"
else
  log_warn "Skipping Neovim setup: nvim not available"
fi

# setup atuin
if command -v atuin >/dev/null 2>&1; then
  # Determine login status without failing the script under 'set -e'
  set +e
  atuin status >/dev/null 2>&1
  ATUIN_LOGGED_IN=$?
  set -e

  if [ "$ATUIN_LOGGED_IN" -ne 0 ]; then
    # TODO: make non-interactive
    atuin login -u sjerred || true
    # Re-check status after login attempt
    set +e
    atuin status >/dev/null 2>&1
    ATUIN_LOGGED_IN=$?
    set -e
  fi

  # Only import if bash history file exists
  if [ -f "$HOME/.bash_history" ]; then
    atuin import auto || true
  fi

  if [ "$ATUIN_LOGGED_IN" -eq 0 ]; then
    atuin sync || true
  fi
fi

# bat
if command -v bat >/dev/null 2>&1; then
  theme_dir="$(bat --config-dir)/themes"
  mkdir -p "${theme_dir}"
  CATPPUCCIN_BAT_COMMIT="6810349b28055dce54076712fc05fc68da4b8ec0"
  bat_themes_tmp="$(mktemp -d)"
  bat_theme_entries=(
    "Catppuccin Latte.tmTheme|Catppuccin%20Latte.tmTheme|a2ddb65bfcf7328802ee4770d1e34ef4093a20fd5c300be3138c99f8a45ed5cb"
    "Catppuccin Frappe.tmTheme|Catppuccin%20Frappe.tmTheme|3446d8a3cfb9eb559bc65a3894e6ae8f3579030fac6130c4f96ff524f3e2784f"
    "Catppuccin Macchiato.tmTheme|Catppuccin%20Macchiato.tmTheme|110090f655b970e569d82fb3780c161769b59ba234c290d0039c1e8c49bb5a06"
    "Catppuccin Mocha.tmTheme|Catppuccin%20Mocha.tmTheme|395566f08ceb301b936b91c077690ef94f7aeb651b121553f201c99c2bd4aa77"
  )
  for entry in "${bat_theme_entries[@]}"; do
    IFS='|' read -r theme_name theme_url_name theme_sha256 <<<"${entry}"
    retry 3 3 curl -fsSL -o "${bat_themes_tmp}/${theme_name}" \
      "https://raw.githubusercontent.com/catppuccin/bat/${CATPPUCCIN_BAT_COMMIT}/themes/${theme_url_name}"
    if ! printf '%s  %s\n' "${theme_sha256}" "${bat_themes_tmp}/${theme_name}" | sha256sum --check --status; then
      rm -rf "${bat_themes_tmp}"
      log_error "Bat theme checksum mismatch for ${theme_name}; aborting theme install"
      exit 1
    fi
  done
  for entry in "${bat_theme_entries[@]}"; do
    IFS='|' read -r theme_name _ <<<"${entry}"
    cp "${bat_themes_tmp}/${theme_name}" "${theme_dir}/${theme_name}"
  done
  rm -rf "${bat_themes_tmp}"
  bat cache --build || log_warn "bat cache rebuild failed"
else
  log_warn "Skipping bat theme setup: bat not available"
fi

# Delta themes — managed by chezmoi (private_dot_config/delta/themes/catppuccin.gitconfig)

# Add fish to /etc/shells and set as default
if command -v fish >/dev/null 2>&1; then
  FISH_PATH="$(command -v fish)"
  if ! grep -qx "${FISH_PATH}" /etc/shells; then
    log_info "Adding fish to /etc/shells"
    echo "${FISH_PATH}" | sudo tee -a /etc/shells >/dev/null
  fi
  if [ "$SHELL" != "${FISH_PATH}" ]; then
    log_info "Setting fish as default shell"
    chsh -s "${FISH_PATH}" || log_warn "Failed to set fish as default shell"
  fi
else
  log_warn "Skipping fish shell setup: fish not available"
fi

# git credential manager
if ! command -v git-credential-manager >/dev/null 2>&1; then
  log_info "Installing Git Credential Manager"
  # renovate: datasource=github-releases depName=git-ecosystem/git-credential-manager
  GCM_VERSION="v3.0.2"
  # Refresh both upstream release asset checksums when changing GCM_VERSION.
  case "$(dpkg --print-architecture)" in
    amd64)
      gcm_arch="x64"
      gcm_sha256="5e8d0d368c1fd5ff57bc33ffe4440e79638427490ef4691fea6bb08c07ed03ef"
      ;;
    arm64)
      gcm_arch="arm64"
      gcm_sha256="ff118acac8550758c557be31730086e6eb356c91831daea0fd1d0af4aa75c8b1"
      ;;
    *)
      gcm_arch=""
      log_warn "GCM has no supported Debian package for this architecture"
      ;;
  esac
  tmpfile="$(mktemp)"
  if [ -n "$gcm_arch" ]; then
    gcm_url="https://github.com/git-ecosystem/git-credential-manager/releases/download/${GCM_VERSION}/gcm-linux-${gcm_arch}-${GCM_VERSION#v}.deb"
    if retry 3 5 curl -fsSL "$gcm_url" -o "$tmpfile"; then
      if printf '%s  %s\n' "$gcm_sha256" "$tmpfile" | sha256sum --check --status; then
        sudo dpkg -i "$tmpfile" || log_warn "GCM package installation failed"
      else
        log_warn "GCM package checksum mismatch; skipping installation"
      fi
    else
      log_warn "Failed to download GCM package"
    fi
  fi
  rm -f "$tmpfile"
fi
if command -v git-credential-manager >/dev/null 2>&1; then
  log_info "GCM configured"
  # git-credential-manager configure || log_warn "GCM configure failed"
  # git config --global credential.credentialStore cache
  # git config --global credential.cacheOptions "--timeout 43200" # 12 hours
else
  log_warn "GCM unavailable; skipping configuration"
fi

# Route coding agents through llm-proxy. chezmoi's llm-proxy-setup hook does this
# once toolkit is built; repeat it here in case the CA was unreachable then.
export PATH="${HOME}/.local/bin:${PATH}"
if command -v toolkit >/dev/null 2>&1; then
  log_info "Syncing LLM gateway CA and enabling workstation proxy"
  if toolkit llm proxy sync-ca && { [ -f "${HOME}/.toolkit/llm-gateway/config.json" ] || toolkit llm proxy enable; }; then
    log_success "LLM gateway proxy configured"
  else
    log_warn "LLM gateway proxy setup failed (verify Tailscale connectivity and re-run: toolkit llm proxy sync-ca && toolkit llm proxy enable)"
  fi
else
  log_warn "toolkit is not installed; run 'bun run install:local' in packages/toolkit, then 'chezmoi apply' to route agents through llm-proxy"
fi

# remove bash/zsh files, history, etc
rm -rf ~/.bash_history ~/.bash_logout ~/.zsh_history ~/.zshrc

# Mark successful completion so subsequent runs are no-ops
sudo mkdir -p /var/lib/dotfiles
sudo touch "$INSTALL_MARKER"
log_success "Dotfiles install completed"

# Also update status file to success explicitly at the very end
write_status_json "success" || true
