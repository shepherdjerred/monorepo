#!/bin/bash

set -Eeuo pipefail
if [[ "${TRACE:-0}" == "1" ]]; then set -x; fi

# --- logging helpers ---
timestamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
log_info() { printf "[%s] [INFO] %s\n" "$(timestamp)" "$*"; }
log_warn() { printf "[%s] [WARN] %s\n" "$(timestamp)" "$*" 1>&2; }
log_error() { printf "[%s] [ERROR] %s\n" "$(timestamp)" "$*" 1>&2; }
log_success() { printf "[%s] [OK] %s\n" "$(timestamp)" "$*"; }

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

# Berkeley Mono's desktop TTFs are local input to this script. Before a macOS
# reinstall, download and extract the static desktop TTF package under
# ~/Downloads. If it lives elsewhere, set
# BERKELEY_MONO_SOURCE_DIR to that extracted directory when running this script.
# The patcher downloaded later is only the public Nerd Fonts glyph patcher.
discover_berkeley_mono_source_dir() {
  if [ -n "${BERKELEY_MONO_SOURCE_DIR:-}" ]; then
    if [ ! -d "${BERKELEY_MONO_SOURCE_DIR}" ]; then
      log_error "BERKELEY_MONO_SOURCE_DIR is not a directory: ${BERKELEY_MONO_SOURCE_DIR}"
      return 1
    fi
    printf "%s\n" "${BERKELEY_MONO_SOURCE_DIR}"
    return 0
  fi

  local regular_fonts=()
  local font_path
  while IFS= read -r font_path; do
    regular_fonts+=("${font_path}")
  done < <(fd --absolute-path --type f '^BerkeleyMono-Regular\.ttf$' "${HOME}/Downloads")

  if [ "${#regular_fonts[@]}" -ne 1 ]; then
    log_error "Expected exactly one BerkeleyMono-Regular.ttf under ${HOME}/Downloads; found ${#regular_fonts[@]}"
    log_error "Set BERKELEY_MONO_SOURCE_DIR to the extracted static TTF directory"
    return 1
  fi

  dirname "${regular_fonts[0]}"
}

log_info "Starting macOS dotfiles install"

# The machine profile ("workstation", "agent-host", or "assistant-host") is
# owned by chezmoi:
# .chezmoi.toml.tmpl records DOTFILES_PROFILE at the first init, validates it,
# and keeps the recorded value when a later run leaves the variable unset.
# DOTFILES_PROFILE is resolved from chezmoi after init below.
DOTFILES_PROFILE="${DOTFILES_PROFILE:-}"

# Install Xcode Command Line Tools if not present
if ! xcode-select -p &>/dev/null; then
  log_info "Installing Xcode Command Line Tools"
  xcode-select --install
  log_info "Waiting for Xcode CLT installation to complete..."
  until xcode-select -p &>/dev/null; do
    sleep 5
  done
  log_success "Xcode CLT installed"
else
  log_info "Xcode CLT already installed"
fi

# Install Homebrew if not present
if ! command -v brew &>/dev/null; then
  log_info "Installing Homebrew"
  tmpfile="$(mktemp)"
  # Renovate tracks this source commit in both bootstrap scripts.
  HOMEBREW_INSTALL_COMMIT="fd85e9884c1263aa12486391775880304aedf65c"
  HOMEBREW_INSTALL_SHA256="1a3e980f037257256f665a6dd3a67091d6f760e62459ea73c1bbd2e454c6530b"
  retry 5 3 curl -fsSL "https://raw.githubusercontent.com/Homebrew/install/${HOMEBREW_INSTALL_COMMIT}/install.sh" -o "$tmpfile"
  if ! printf '%s  %s\n' "$HOMEBREW_INSTALL_SHA256" "$tmpfile" | shasum -a 256 --check --status; then
    rm -f "$tmpfile"
    log_error "Homebrew install script checksum mismatch; refusing to execute"
    exit 1
  fi
  /bin/bash "$tmpfile"
  rm -f "$tmpfile"
  eval "$(/opt/homebrew/bin/brew shellenv)"
  log_success "Homebrew installed"
else
  log_info "Homebrew already installed"
  eval "$(/opt/homebrew/bin/brew shellenv)"
fi

# Install chezmoi first
if ! command -v chezmoi &>/dev/null; then
  log_info "Installing chezmoi"
  retry 5 3 brew install -q chezmoi
fi

# Resolve the dotfiles source before installing the Brewfile. Chezmoi setup
# hooks depend on tools from that Brewfile, so applying first can incorrectly
# record a run-once hook as complete while its prerequisite is still missing.
if [ -n "${DOTFILES_LOCAL_PATH:-}" ] && [ -d "${DOTFILES_LOCAL_PATH}" ]; then
  DOTFILES_SOURCE_DIR="$(cd "${DOTFILES_LOCAL_PATH}" && pwd)"
  log_info "Using local dotfiles from: ${DOTFILES_SOURCE_DIR}"
else
  log_info "Cloning dotfiles from GitHub"
  mkdir -p "${HOME}/git"
  if [ -d "${HOME}/git/monorepo/.git" ]; then
    retry 3 5 git -C "${HOME}/git/monorepo" pull --ff-only
  else
    retry 3 5 git clone --depth 1 https://github.com/shepherdjerred/monorepo.git "${HOME}/git/monorepo"
  fi
  DOTFILES_SOURCE_DIR="${HOME}/git/monorepo/packages/dotfiles"
fi

# Record the profile without applying, so every later step can depend on it.
chezmoi init --source "${DOTFILES_SOURCE_DIR}"
DOTFILES_PROFILE="$(chezmoi execute-template '{{ .profile }}')"
log_info "Machine profile: ${DOTFILES_PROFILE}"

# Install Brewfile
if command -v brew &>/dev/null; then
  log_info "Trusting third-party Homebrew formulae"
  if [ "${DOTFILES_PROFILE}" == "assistant-host" ]; then
    # Only the third-party formulae .chezmoidata/assistant-host.yaml keeps.
    third_party_formulae=(
      "cormacrelf/tap/dark-notify"
      "dsully/tap/macos-defaults"
      "rsteube/tap/carapace"
    )
  else
    third_party_formulae=(
      "artginzburg/tap/sudo-touchid"
      "cormacrelf/tap/dark-notify"
      "dsully/tap/macos-defaults"
      "lightpanda-io/browser/lightpanda"
      "rsteube/tap/carapace"
      "siderolabs/tap/talosctl"
    )
  fi
  for formula in "${third_party_formulae[@]}"; do
    tap="${formula%/*}"
    retry 3 5 brew tap "$tap"
    brew trust --formula "$formula"
  done

  # Woodpecker publishes no Homebrew formula, so its CLI is a pinned release
  # binary. `toolkit woodpecker` shells out to it. Assistant hosts run no
  # toolkit.
  # renovate: datasource=github-releases depName=woodpecker-ci/woodpecker
  woodpecker_cli_version="3.21.0"
  woodpecker_cli_sha256="a91871cfc64d621123f7c4126419e8eef26cad1fb5d4b343d02b801ef22b270a"
  if [ "${DOTFILES_PROFILE}" != "assistant-host" ] && [ ! -x "${HOME}/.local/bin/woodpecker-cli" ]; then
    log_info "Installing woodpecker-cli ${woodpecker_cli_version}"
    mkdir -p "${HOME}/.local/bin"
    woodpecker_tmp_dir="$(mktemp -d)"
    woodpecker_archive="${woodpecker_tmp_dir}/woodpecker-cli.tar.gz"
    retry 3 5 curl -fsSL -o "${woodpecker_archive}" \
      "https://github.com/woodpecker-ci/woodpecker/releases/download/v${woodpecker_cli_version}/woodpecker-cli_darwin_arm64.tar.gz"
    if ! printf '%s  %s\n' "${woodpecker_cli_sha256}" "${woodpecker_archive}" | shasum -a 256 --check --status; then
      rm -rf "${woodpecker_tmp_dir}"
      log_error "woodpecker-cli archive checksum mismatch; refusing to extract"
      exit 1
    fi
    tar -xzf "${woodpecker_archive}" -C "${HOME}/.local/bin" woodpecker-cli
    chmod 755 "${HOME}/.local/bin/woodpecker-cli"
    rm -rf "${woodpecker_tmp_dir}"
    log_success "woodpecker-cli installed"
  fi

  # Install the profile's rendered Brewfile before applying, so setup hooks
  # still run after their prerequisites exist.
  log_info "Installing Brewfile packages"
  rendered_brewfile="$(mktemp)"
  chezmoi execute-template <"${DOTFILES_SOURCE_DIR}/dot_Brewfile.tmpl" >"${rendered_brewfile}"
  retry 3 5 brew bundle --file="${rendered_brewfile}"
  rm -f "${rendered_brewfile}"
  # npm 11 skips install scripts for packages not in allow-scripts, which
  # leaves these global CLIs without the binaries their scripts download
  # (nvim-treesitter then cannot build parsers). `npm config set` merges into
  # ~/.npmrc instead of replacing it. Run from $HOME: inside a workspace (such
  # as the monorepo) `npm config` fails with ENOWORKSPACES. Assistant hosts
  # install no npm packages.
  if [ "${DOTFILES_PROFILE}" != "assistant-host" ]; then
    npm_script_packages=(tree-sitter-cli)
    (
      cd "${HOME}"
      npm config set allow-scripts="$(
        IFS=,
        echo "${npm_script_packages[*]}"
      )" --location=user
      npm rebuild -g "${npm_script_packages[@]}"
    )
  fi
  log_success "Brewfile packages installed"

  log_info "Applying dotfiles after package prerequisites are installed"
  if ! chezmoi init --source "${DOTFILES_SOURCE_DIR}" --apply --keep-going; then
    log_warn "chezmoi apply encountered errors; continuing because secrets may be unavailable"
  fi

  log_info "Installing persistent launchd file limits"
  sudo /bin/bash "${DOTFILES_SOURCE_DIR}/macos-file-limits/install.sh"
  log_success "Launchd file limits installed; a fresh login is required for existing apps"

  # Every Mac is reached over Tailscale SSH, which only the open-source
  # tailscaled supports. Install the daemon once: rerunning
  # install-system-daemon restarts it and would drop this very session when
  # the installer runs over Tailscale SSH.
  if ! launchctl print system/com.tailscale.tailscaled &>/dev/null; then
    log_info "Installing tailscaled as a system daemon"
    sudo tailscaled install-system-daemon
    log_success "tailscaled installed; run: sudo tailscale up --ssh --hostname=<name>"
  else
    log_info "tailscaled system daemon already installed"
  fi

  if [ "${DOTFILES_PROFILE}" == "workstation" ]; then
    log_info "Enabling Touch ID for sudo, including terminal multiplexer support"
    sudo-touchid --with-reattach
    log_success "Touch ID for sudo enabled"

    log_info "Patching and installing Berkeley Mono"
    berkeley_mono_source_dir="$(discover_berkeley_mono_source_dir)"
    berkeley_mono_patcher="$(dirname "${DOTFILES_SOURCE_DIR}")/fonts/patch-berkeley-mono.py"
    if [ ! -f "${berkeley_mono_patcher}" ]; then
      log_error "Berkeley Mono patcher is missing: ${berkeley_mono_patcher}"
      exit 1
    fi
    uv run "${berkeley_mono_patcher}" \
      "${berkeley_mono_source_dir}" \
      "${HOME}/.cache/berkeley-mono/patched" \
      --install
    log_success "Berkeley Mono patched and installed"
  fi

  # Apply macOS app defaults (run_onchange won't re-trigger since hashes unchanged)
  if command -v macos-defaults &>/dev/null && [ -d "$HOME/.config/macos-defaults" ]; then
    log_info "Applying macOS app defaults"
    macos-defaults apply ~/.config/macos-defaults/ || log_warn "macos-defaults apply failed"
  fi
else
  log_warn "Skipping brew bundle: brew not available"
fi

# Open apps that need manual Gatekeeper approval.
# These are unsigned or ad-hoc signed apps from Homebrew that macOS blocks on first launch.
# The user must click "Open Anyway" in System Settings > Privacy & Security for each.
log_info "Opening apps that need Gatekeeper approval..."
log_info "If prompted, go to System Settings > Privacy & Security and click 'Open Anyway'"
# Syntax Highlight: Quick Look extension for code syntax highlighting (unsigned Homebrew cask)
open "/Applications/Syntax Highlight.app" 2>/dev/null || true
# QLMarkdown: Quick Look extension for Markdown rendering (unsigned Homebrew cask)
open "/Applications/QLMarkdown.app" 2>/dev/null || true

# Install language runtimes via mise. Assistant hosts keep mise only for the
# shell's shims mode and install no runtimes.
if [ "${DOTFILES_PROFILE}" == "assistant-host" ]; then
  log_info "Assistant host: skipping mise runtimes"
elif command -v mise &>/dev/null; then
  log_info "Installing language runtimes via mise"
  retry 3 5 mise install --yes
  log_success "Mise runtimes installed"

  log_info "Registering the active mise JDK with macOS"
  java_path="$(mise where java)"
  java_contents="${java_path}/Contents"
  system_java_contents="/Library/Java/JavaVirtualMachines/mise-java.jdk/Contents"
  if [ ! -d "$java_contents" ]; then
    log_error "Active mise Java installation is not a macOS JDK: ${java_path}"
    exit 1
  fi
  if [ -e "$system_java_contents" ] && [ ! -L "$system_java_contents" ]; then
    log_error "Refusing to replace non-symlink JDK registration: ${system_java_contents}"
    exit 1
  fi
  sudo mkdir -p "$(dirname "$system_java_contents")"
  sudo ln -sfn "$java_contents" "$system_java_contents"
  log_success "Active mise JDK registered with macOS"
else
  log_warn "Skipping mise install: mise not available"
fi

# Install Fisher (fish plugin manager)
if command -v fish &>/dev/null; then
  log_info "Installing Fisher and fish plugins"
  FISHER_COMMIT="8531fd88e71c97d1019307d2cfe808f6410ca179"
  FISHER_SHA256="3400180d25fe069ccb792efff76f7560a1e2faac5fcae943ce54a0d62ce33c36"
  fisher_script="$(mktemp)"
  retry 3 3 curl -fsSL "https://raw.githubusercontent.com/jorgebucaran/fisher/${FISHER_COMMIT}/functions/fisher.fish" -o "$fisher_script"
  if ! printf '%s  %s\n' "$FISHER_SHA256" "$fisher_script" | shasum -a 256 --check --status; then
    rm -f "$fisher_script"
    log_error "Fisher bootstrap script checksum mismatch; refusing to execute"
    exit 1
  fi
  # $argv is expanded by fish, not bash.
  fish -c "source \"\$argv[1]\" && fisher install \"jorgebucaran/fisher@\$argv[2]\"" "$fisher_script" "$FISHER_COMMIT"
  rm -f "$fisher_script"
  chezmoi apply --force --exclude templates && fish -c "fisher update"
  log_success "Fisher and plugins installed"
else
  log_warn "Skipping fisher install: fish not available"
fi

# Neovim: install plugins, LSP servers, and tree-sitter parsers. Assistant hosts
# have no tree-sitter CLI or compilers; plugins bootstrap on first launch.
if [ "${DOTFILES_PROFILE}" == "assistant-host" ]; then
  log_info "Assistant host: skipping Neovim plugin and parser install"
elif command -v nvim &>/dev/null; then
  log_info "Installing Neovim plugins"
  nvim --headless "+Lazy! sync" +qa
  log_info "Installing tree-sitter parsers"
  nvim --headless "+lua require('config.treesitter').install():wait(300000)" +qa
  log_success "Neovim setup complete"
else
  log_warn "Skipping Neovim setup: nvim not available"
fi

# Setup Atuin
if command -v atuin &>/dev/null; then
  log_info "Setting up Atuin"
  set +e
  atuin status &>/dev/null
  ATUIN_LOGGED_IN=$?
  set -e

  # Agent and assistant hosts keep history local so agents cannot search
  # other devices'.
  if [ "${DOTFILES_PROFILE}" != "workstation" ]; then
    log_info "${DOTFILES_PROFILE}: leaving Atuin local-only (no login or sync)"
  elif [ "$ATUIN_LOGGED_IN" -ne 0 ]; then
    atuin login -u sjerred || true
    set +e
    atuin status &>/dev/null
    ATUIN_LOGGED_IN=$?
    set -e
  fi

  if [ "${DOTFILES_PROFILE}" == "workstation" ] && [ "$ATUIN_LOGGED_IN" -eq 0 ]; then
    atuin sync || true
  fi
  log_success "Atuin configured"
fi

# Initialize desktop services that should survive login/reboot. Syncthing
# device and folder enrollment remains an explicit operator step.
if [ -d "/Applications/Syncthing.app" ]; then
  log_info "Starting Syncthing and enabling launch at login"
  defaults write com.github.xor-gate.syncthing-macosx StartAtLogin -bool true
  if [ "$(osascript -e 'tell application "System Events" to exists login item "Syncthing"')" != "true" ]; then
    osascript -e 'tell application "System Events" to make login item at end with properties {path:"/Applications/Syncthing.app", hidden:true}'
  fi
  open -a Syncthing
fi

if command -v orbctl &>/dev/null; then
  log_info "Starting OrbStack and enabling launch at login"
  orbctl config set app.start_at_login true
  if [ "${DOTFILES_PROFILE}" == "agent-host" ]; then
    # The admin setup links the CLI into /usr/local/bin through a GUI admin
    # prompt that no one answers on a headless host, which also stalls the
    # per-user ~/.orbstack/bin and shell integration fish sources.
    orbctl config set setup.use_admin false
  fi
  orbctl start
  # The shells source ~/.orbstack/shell/init2.*, which puts ~/.orbstack/bin
  # on PATH; this installer's own PATH never has it.
  if [ ! -x "${HOME}/.orbstack/bin/docker" ]; then
    log_warn "OrbStack is running but Docker CLI setup is incomplete; finish setup in the OrbStack app"
    open -a OrbStack
  fi
fi

# Bat themes
if command -v bat &>/dev/null; then
  log_info "Installing bat Catppuccin themes"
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
    if ! printf '%s  %s\n' "${theme_sha256}" "${bat_themes_tmp}/${theme_name}" | shasum -a 256 --check --status; then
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
  log_success "Bat themes installed"
fi

# Delta themes — managed by chezmoi (private_dot_config/delta/themes/catppuccin.gitconfig)

# Add fish to /etc/shells and set as default
if command -v fish &>/dev/null; then
  FISH_PATH="$(command -v fish)"
  if ! grep -qx "${FISH_PATH}" /etc/shells; then
    log_info "Adding fish to /etc/shells"
    echo "${FISH_PATH}" | sudo tee -a /etc/shells >/dev/null
  fi
  if [ "$SHELL" != "${FISH_PATH}" ]; then
    log_info "Setting fish as default shell"
    chsh -s "${FISH_PATH}" || log_warn "Failed to set fish as default shell"
  fi
fi

# Route coding agents through llm-proxy. chezmoi's llm-proxy-setup hook does this
# once toolkit is built; repeat it here in case the CA was unreachable then.
if [ "${DOTFILES_PROFILE}" != "assistant-host" ]; then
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
fi

log_success "Automated macOS dotfiles install completed"
log_warn "Manual setup remains; review packages/dotfiles/MACOS_FRESH_INSTALL.md"
