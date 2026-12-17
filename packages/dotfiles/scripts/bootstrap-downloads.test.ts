import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const source = (name: string) =>
  Bun.file(path.resolve(import.meta.dir, "..", name)).text();
const fixtureHash = createHash("sha256").update("valid package").digest("hex");

async function runGcm(architecture: string, valid: boolean) {
  const contents = await source("install.sh");
  const section = contents
    .split("# git credential manager\n")[1]
    ?.split("\nif command -v git-credential-manager")[0];
  if (section === undefined) throw new Error("GCM bootstrap section missing");
  const input = valid
    ? section.replaceAll(/[0-9a-f]{64}/gu, fixtureHash)
    : section;
  const result = spawnSync(
    "bash",
    [
      "-c",
      String.raw`
set -eu
command() { return 1; }
dpkg() { printf '%s' "$TEST_ARCH"; }
sudo() { printf 'installed:%s\n' "$1"; }
log_info() { :; }
log_warn() { printf 'warning:%s\n' "$*"; }
retry() { shift 2; "$@"; }
curl() { printf '%s\n' "$2"; printf 'valid package' > "$4"; }
sha256sum() { shasum -a 256 "$@"; }
${input}
`,
    ],
    {
      encoding: "utf8",
      env: { ...Bun.env, TEST_ARCH: architecture },
      windowsHide: true,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

describe.skipIf(process.platform === "win32")("bootstrap downloads", () => {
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
      const script = `set -eu\ncurl() { printf 'changed package' > "$4"; }\n${section}`;
      const result = spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        env: { ...Bun.env, HOME: home },
        windowsHide: true,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("command not found");
      expect(await Bun.file(installed).text()).toBe("original package");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
