import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

const DOTFILES_DIR = path.resolve(import.meta.dirname, "..", "..");
const DOTFILES_WINDOWS_DIR = path.resolve(
  DOTFILES_DIR,
  "..",
  "dotfiles-windows",
);

async function extractDarwinScript(templatePath: string): Promise<string> {
  const raw = await readFile(templatePath, "utf8");
  return raw
    .replace(/^\{\{- if eq \.chezmoi\.os "darwin" -\}\}\n/, "")
    .replace(/\n\{\{- end -\}\}\n?$/, "\n");
}

test("reconcile-mise-shims removes stale ~/.local/bin/mise, prunes broken shims, and runs reshim", async () => {
  if (process.platform === "win32") {
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "mise-reconcile-"));
  try {
    const fakeHome = path.join(dir, "home");
    const fakeBrewBin = path.join(dir, "brew-mise");
    const reshimLog = path.join(dir, "reshim.log");
    const localBin = path.join(fakeHome, ".local", "bin");
    const shimsDir = path.join(fakeHome, ".local", "share", "mise", "shims");
    const scriptPath = path.join(dir, "reconcile.sh");

    await mkdir(localBin, { recursive: true });
    await mkdir(shimsDir, { recursive: true });
    await writeFile(
      fakeBrewBin,
      `#!/bin/bash\nprintf '%s\\n' "$*" >> "${reshimLog}"\n`,
      "utf8",
    );
    await chmod(fakeBrewBin, 0o755);

    const staleMise = path.join(localBin, "mise");
    await writeFile(staleMise, "#!/bin/bash\necho old\n", "utf8");
    await chmod(staleMise, 0o755);

    // Shim pointing to stale ~/.local/bin/mise
    await symlink(staleMise, path.join(shimsDir, "bun"));
    // Dangling shim pointing to a removed binary
    await symlink(
      path.join(dir, "missing-mise"),
      path.join(shimsDir, "typeshare.exe"),
    );
    // Healthy shim pointing to brew mise
    await symlink(fakeBrewBin, path.join(shimsDir, "node"));

    const script = await extractDarwinScript(
      path.join(DOTFILES_DIR, "run_after_reconcile-mise-shims.sh.tmpl"),
    );
    await writeFile(scriptPath, script, "utf8");
    await chmod(scriptPath, 0o755);

    const first = Bun.spawnSync(["bash", scriptPath], {
      env: { ...Bun.env, HOME: fakeHome, BREW_MISE_BIN: fakeBrewBin },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(first.exitCode).toBe(0);
    await expect(lstat(staleMise)).rejects.toThrow();
    await expect(lstat(path.join(shimsDir, "bun"))).rejects.toThrow();
    await expect(lstat(path.join(shimsDir, "typeshare.exe"))).rejects.toThrow();
    await expect(lstat(path.join(shimsDir, "node"))).resolves.toBeDefined();
    const firstLog = await readFile(reshimLog, "utf8");
    expect(firstLog.trim()).toBe("reshim --force");

    // Second run with clean state is a no-op and does not re-run reshim.
    const second = Bun.spawnSync(["bash", scriptPath], {
      env: { ...Bun.env, HOME: fakeHome, BREW_MISE_BIN: fakeBrewBin },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(second.exitCode).toBe(0);
    expect(second.stdout.toString("utf8").trim()).toBe("");
    const secondLog = await readFile(reshimLog, "utf8");
    expect(secondLog.trim()).toBe("reshim --force");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("macOS SSH config enables accept-new for Tailscale SSH peers while keeping desktop strict", async () => {
  const config = await readFile(
    path.join(DOTFILES_DIR, "private_dot_ssh", "private_config.tmpl"),
    "utf8",
  );
  const desktopIndex = config.indexOf("Host desktop");
  const tailscaleIndex = config.indexOf(
    "Host macbook karpathy jobs *.tailnet-1a49.ts.net !desktop.tailnet-1a49.ts.net",
  );
  const wildcardIndex = config.indexOf("Host *");

  expect(desktopIndex).toBeGreaterThan(-1);
  expect(tailscaleIndex).toBeGreaterThan(desktopIndex);
  expect(wildcardIndex).toBeGreaterThan(tailscaleIndex);
  expect(config).toContain("StrictHostKeyChecking yes");
  expect(config).toContain("StrictHostKeyChecking accept-new");
});

test("Windows SSH config includes macbook, karpathy, and jobs with accept-new", async () => {
  const config = await readFile(
    path.join(DOTFILES_WINDOWS_DIR, "private_dot_ssh", "private_config"),
    "utf8",
  );
  for (const host of ["macbook", "karpathy", "jobs"]) {
    const pattern = new RegExp(
      `Host ${host}\\n[\\s\\S]*?HostName ${host}\\.tailnet-1a49\\.ts\\.net[\\s\\S]*?StrictHostKeyChecking accept-new`,
    );
    expect(config).toMatch(pattern);
  }
});

test("Windows bootstrap and chezmoi apply clear sshd.exe EnforceRedirectionTrust bit 0x10", async () => {
  const [installPs1, reconcilePs1, readme] = await Promise.all([
    readFile(path.join(DOTFILES_WINDOWS_DIR, "install.ps1"), "utf8"),
    readFile(
      path.join(
        DOTFILES_WINDOWS_DIR,
        "run_after_reconcile-sshd-redirection-guard.ps1.tmpl",
      ),
      "utf8",
    ),
    readFile(path.join(DOTFILES_WINDOWS_DIR, "README.md"), "utf8"),
  ]);

  for (const script of [installPs1, reconcilePs1]) {
    expect(script).toContain(String.raw`Image File Execution Options\sshd.exe`);
    expect(script).toContain("MitigationOptions");
    expect(script).toContain("0x10");
    expect(script).toContain("Restart-Service");
  }
  expect(reconcilePs1).toContain("WindowsBuiltInRole]::Administrator");
  expect(readme).toContain("EnforceRedirectionTrust");
  expect(readme).toContain("448");
});

test("local-device-sync skill records jobs as assistant-host", async () => {
  const skill = await readFile(
    path.join(
      DOTFILES_DIR,
      "dot_agents",
      "skills",
      "local-device-sync",
      "SKILL.md",
    ),
    "utf8",
  );
  expect(skill).toContain(
    "| Jobs     | `jobs`       | `packages/dotfiles`, `assistant-host`",
  );
});
