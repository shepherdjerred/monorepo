import path from "node:path";
import { auditPreparation, parseAuditSelection } from "#src/selection.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..", "..");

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
  const { install, prerequisites } = auditPreparation(
    parseAuditSelection(process.env).surfaces,
  );
  const installStatus = await runStep([
    path.join(REPO_ROOT, "ci/scripts/bun-install.sh"),
    "--frozen-lockfile",
    ...install.flatMap((name) => ["--filter", name]),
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
    ...prerequisites.flatMap((name) => ["--filter", name]),
  ]);
}

process.exitCode = await prepareCi();
