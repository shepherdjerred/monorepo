import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..", "..");

const INSTALL_FILTERS = [
  "@shepherdjerred/monorepo",
  "@shepherdjerred/root-scripts",
  "@scout-for-lol/design-audit",
  "@scout-for-lol/frontend",
  "@scout-for-lol/docs-site",
  "@scout-for-lol/app",
  "@scout-for-lol/backend",
  "scout-for-lol",
] as const;

const PREREQUISITE_FILTERS = [
  "@scout-for-lol/frontend^...",
  "@scout-for-lol/docs-site^...",
  "@scout-for-lol/app^...",
  "@scout-for-lol/backend^...",
] as const;

async function runStep(command: readonly string[]): Promise<number> {
  const child = Bun.spawn([...command], {
    cwd: REPO_ROOT,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return await child.exited;
}

async function prepareCi(): Promise<number> {
  const installStatus = await runStep([
    path.join(REPO_ROOT, "ci/scripts/bun-install.sh"),
    "--frozen-lockfile",
    ...INSTALL_FILTERS.flatMap((name) => ["--filter", name]),
  ]);
  if (installStatus !== 0) {
    return installStatus;
  }

  // Astro imports the Open Graph integration and design system build output.
  // The audit runner boots the surfaces themselves.
  return await runStep([
    "bun",
    "x",
    "--no-install",
    "turbo",
    "run",
    "generate",
    "build",
    ...PREREQUISITE_FILTERS.flatMap((name) => ["--filter", name]),
  ]);
}

process.exitCode = await prepareCi();
