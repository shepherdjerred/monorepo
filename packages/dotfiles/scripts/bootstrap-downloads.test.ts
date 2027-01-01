import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const source = (name: string) =>
  Bun.file(path.resolve(import.meta.dir, "..", name)).text();
const fixtureHash = createHash("sha256").update("valid package").digest("hex");

function resolveBash(): string | null {
  if (process.platform !== "win32") return "bash";
  const gitBash = String.raw`C:\Program Files\Git\bin\bash.exe`;
  return Bun.file(gitBash).size > 0 ? gitBash : null;
}

const bashExecutable = resolveBash();

const shasumPolyfill = String.raw`
if ! type -P sha256sum >/dev/null 2>&1; then sha256sum() { shasum -a 256 "$@"; }; fi
if ! type -P shasum >/dev/null 2>&1; then shasum() { shift 2; sha256sum "$@"; }; fi
`;

async function runGcm(architecture: string, valid: boolean) {
  if (bashExecutable === null) throw new Error("bash unavailable");
  const contents = await source("install.sh");
  const section = contents
    .split("# git credential manager\n")[1]
    ?.split("\nif command -v git-credential-manager")[0];
  if (section === undefined) throw new Error("GCM bootstrap section missing");
  const input = valid
    ? section.replaceAll(/[0-9a-f]{64}/gu, fixtureHash)
    : section;
  const result = Bun.spawnSync(
    [
      bashExecutable,
      "-c",
      String.raw`
set -eu
${shasumPolyfill}
command() { return 1; }
dpkg() { printf '%s' "$TEST_ARCH"; }
sudo() { printf 'installed:%s\n' "$1"; }
log_info() { :; }
log_warn() { printf 'warning:%s\n' "$*"; }
retry() { shift 2; "$@"; }
curl() { printf '%s\n' "$2"; printf 'valid package' > "$4"; }
${input}
`,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...Bun.env, TEST_ARCH: architecture },
      windowsHide: true,
    },
  );
  expect(result.exitCode, result.stderr.toString("utf8")).toBe(0);
  return result.stdout.toString("utf8");
}

function runVerifiedSection(script: string, env: Record<string, string> = {}) {
  if (bashExecutable === null) throw new Error("bash unavailable");
  const result = Bun.spawnSync([bashExecutable, "-c", script], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...Bun.env, ...env },
    windowsHide: true,
  });
  return {
    status: result.exitCode,
    stdout: result.stdout.toString("utf8"),
    stderr: result.stderr.toString("utf8"),
  };
}

function fisherHarness(body: string): string {
  return String.raw`
set -eu
${shasumPolyfill}
command() { return 0; }
log_info() { :; }
log_warn() { printf 'warning:%s\n' "$*"; }
log_error() { printf 'error:%s\n' "$*" >&2; }
retry() { shift 2; "$@"; }
curl() { printf 'valid package' > "$4"; }
fish() { printf 'fish:%s\n' "$*"; }
chezmoi() { printf 'chezmoi:%s\n' "$*"; }
${body}
`;
}

async function runBatThemes(body: string) {
  const configDir = await mkdtemp(path.join(tmpdir(), "dotfiles-bat-"));
  try {
    const script = String.raw`
set -eu
${shasumPolyfill}
command() { return 0; }
log_info() { :; }
log_warn() { printf 'warning:%s\n' "$*"; }
log_error() { printf 'error:%s\n' "$*" >&2; }
retry() { shift 2; "$@"; }
bat() {
  if [ "$1" = "--config-dir" ]; then
    printf '%s' "$TEST_BAT_CONFIG"
  else
    printf 'bat:%s\n' "$*"
  fi
}
curl() { printf 'valid package' > "$3"; }
${body}
`;
    const result = runVerifiedSection(script, {
      TEST_BAT_CONFIG: configDir,
    });
    const installed: string[] = await readdir(
      path.join(configDir, "themes"),
    ).catch(() => []);
    return { result, installed };
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
}

describe("bootstrap download checksum contracts", () => {
  test("every bootstrap script pins SHA-256 digests and avoids curl-to-shell pipes", async () => {
    const linuxInstall = await source("install.sh");
    const macosInstall = await source("install_macos.sh");
    const windowsInstall = await Bun.file(
      path.join(repoRoot, "packages/dotfiles-windows/install.ps1"),
    ).text();
    const macCiBootstrap = await Bun.file(
      path.join(repoRoot, "packages/homelab/mac-ci/bootstrap.sh"),
    ).text();

    for (const [name, content] of [
      ["install.sh", linuxInstall],
      ["install_macos.sh", macosInstall],
      ["install.ps1", windowsInstall],
      ["mac-ci/bootstrap.sh", macCiBootstrap],
    ] as const) {
      expect(
        content,
        `${name} must not pipe curl directly to source`,
      ).not.toMatch(/curl\b[^\n]*\|\s*source\b/u);
      expect(
        content,
        `${name} must not execute curl output via command substitution`,
      ).not.toMatch(/\/bin\/bash\s+-c\s+"?\$\(curl\b/u);
    }

    expect(linuxInstall).toMatch(/HOMEBREW_INSTALL_SHA256="[a-f0-9]{64}"/u);
    expect(linuxInstall).toMatch(/FISHER_SHA256="[a-f0-9]{64}"/u);
    expect(macosInstall).toMatch(/HOMEBREW_INSTALL_SHA256="[a-f0-9]{64}"/u);
    expect(macosInstall).toMatch(/woodpecker_cli_sha256="[a-f0-9]{64}"/u);
    expect(macosInstall).toMatch(/FISHER_SHA256="[a-f0-9]{64}"/u);
    expect(windowsInstall).toMatch(/\$FISHER_SHA256\s*=\s*"[a-f0-9]{64}"/u);
    expect(macCiBootstrap).toMatch(/HOMEBREW_INSTALL_SHA256="[a-f0-9]{64}"/u);
    expect(macCiBootstrap).toMatch(/WOODPECKER_AGENT_SHA256="[a-f0-9]{64}"/u);
  });
});

describe.skipIf(bashExecutable === null)("bootstrap downloads", () => {
  test.each([
    ["amd64", "x64"],
    ["arm64", "arm64"],
  ])(
    "installs the pinned GCM release for %s only after verifying it",
    async (architecture, assetArchitecture) => {
      const output = await runGcm(architecture, true);
      expect(output).toContain(`gcm-linux-${assetArchitecture}-3.0.2.deb`);
      expect(output).toContain("installed:dpkg");
    },
  );

  test("does not install corrupt or unsupported GCM downloads", async () => {
    const corrupt = await runGcm("amd64", false);
    const unsupported = await runGcm("s390x", true);
    expect(corrupt).toContain("checksum mismatch");
    expect(corrupt).not.toContain("installed:dpkg");
    expect(unsupported).toContain("no supported Debian package");
    expect(unsupported).not.toContain("installed:dpkg");
  });

  test("Fisher bootstrap accepts matching SHA-256 and rejects tampered script", async () => {
    const contents = await source("install.sh");
    const section = contents
      .split("# install fisher\n")[1]
      ?.split("\n# Neovim:")[0];
    if (section === undefined) throw new Error("Fisher section missing");
    const validSection = section.replaceAll(/[0-9a-f]{64}/gu, fixtureHash);
    const ok = runVerifiedSection(fisherHarness(validSection));
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('fish:-c source "$argv[1]"');

    const tampered = runVerifiedSection(fisherHarness(section));
    expect(tampered.status).not.toBe(0);
    expect(tampered.stderr).toContain("checksum mismatch");
    expect(tampered.stdout).not.toContain("fish:");
  });

  test("bat themes copy all four files only when every SHA-256 passes", async () => {
    const contents = await source("install.sh");
    const section = contents.split("# bat\n")[1]?.split("\n# Delta themes")[0];
    if (section === undefined) throw new Error("bat theme section missing");

    const validSection = section.replaceAll(/[0-9a-f]{64}/gu, fixtureHash);
    const partialTamper = validSection.replace(fixtureHash, "0".repeat(64));

    const ok = await runBatThemes(validSection);
    expect(ok.result.status, ok.result.stderr).toBe(0);
    expect(ok.installed.toSorted()).toEqual([
      "Catppuccin Frappe.tmTheme",
      "Catppuccin Latte.tmTheme",
      "Catppuccin Macchiato.tmTheme",
      "Catppuccin Mocha.tmTheme",
    ]);

    const tampered = await runBatThemes(partialTamper);
    expect(tampered.result.status).not.toBe(0);
    expect(tampered.result.stderr).toContain("checksum mismatch");
    expect(tampered.installed).toEqual([]);
  });

  test("Package Control rejects a changed release artifact before replacing it", async () => {
    const contents = await source(
      "run_once_after_install-sublime-package-control.sh.tmpl",
    );
    const section = contents
      .split("# Install Package Control\n")[1]
      ?.split("\n# Install Catppuccin")[0];
    if (section === undefined)
      throw new Error("Package Control bootstrap section missing");
    const home = await mkdtemp(
      path.join(tmpdir(), "dotfiles-package-control-"),
    );
    try {
      const installed = path.join(
        home,
        "Library/Application Support/Sublime Text/Installed Packages/Package Control.sublime-package",
      );
      await mkdir(path.dirname(installed), { recursive: true });
      await Bun.write(installed, "original package");
      const script = `set -eu\n${shasumPolyfill}\ncurl() { printf 'changed package' > "$4"; }\n${section}`;
      const result = runVerifiedSection(script, { HOME: home });
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("command not found");
      expect(await Bun.file(installed).text()).toBe("original package");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
