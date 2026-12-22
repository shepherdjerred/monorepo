import path from "node:path";

// Builds every Windows project, the app's MSIX, and the standalone unpackaged
// win-x64 executable on Linux in the pinned windows-cross-compiler-winui image.
const packageRoot = path.resolve(import.meta.dir, "..");
const repositoryRoot = path.resolve(packageRoot, "..", "..");
const digestFile = path.join(
  repositoryRoot,
  "packages",
  "windows-cross-compiler",
  "images",
  "windows-cross-compiler-winui",
  "DIGEST",
);

export type CrossPackageOptions = {
  readonly allowNonAmd64: boolean;
};

export function parseCrossPackageArgs(
  argv: readonly string[],
): CrossPackageOptions {
  let allowNonAmd64 = false;
  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg === "--allow-non-amd64") {
      allowNonAmd64 = true;
      continue;
    }
    throw new Error(
      `Unknown argument ${arg}; supported flags: --allow-non-amd64`,
    );
  }
  return { allowNonAmd64 };
}

export function assertDockerEngineAmd64(
  architecture: string,
  options: CrossPackageOptions,
): void {
  const normalized = architecture.trim().toLowerCase();
  if (normalized === "x86_64" || normalized === "amd64") {
    return;
  }
  if (options.allowNonAmd64) {
    return;
  }
  throw new Error(
    `Docker engine architecture is "${normalized || "unknown"}", expected x86_64/amd64 for windows-cross-compiler-winui. Point DOCKER_HOST to an x86_64 Docker daemon or pass --allow-non-amd64 to emulate.`,
  );
}

function readDockerEngineArchitecture(): string {
  const result = Bun.spawnSync(
    ["docker", "info", "--format", "{{.Architecture}}"],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (result.exitCode !== 0) {
    const detail = new TextDecoder().decode(result.stderr).trim();
    throw new Error(
      `docker info failed (exit ${String(result.exitCode)}): ${detail || "is the Docker daemon running?"}`,
    );
  }
  return new TextDecoder().decode(result.stdout).trim();
}

async function assertHostDiskSpace(): Promise<void> {
  const preflightScript = path.join(
    repositoryRoot,
    "scripts",
    "lib",
    "preflight",
    "docker-disk-preflight.ts",
  );
  const child = Bun.spawn([process.execPath, preflightScript, packageRoot], {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const options = parseCrossPackageArgs(argv);

  const digestSource = Bun.file(digestFile);
  if (!(await digestSource.exists())) {
    throw new Error(
      `${digestFile} is missing; the windows-cross-compiler-winui image has not been pinned yet.`,
    );
  }
  const digestText = await digestSource.text();
  const digest = digestText.trim();
  if (!/^sha256:[\da-f]{64}$/u.test(digest)) {
    throw new Error(`${digestFile} does not hold a canonical image digest.`);
  }
  const image = `docker.io/shepherdjerred/windows-cross-compiler-winui@${digest}`;

  assertDockerEngineAmd64(readDockerEngineArchitecture(), options);
  await assertHostDiskSpace();

  const workdir = "/workspace/packages/tasknotes-windows";

  const child = Bun.spawn(
    [
      "docker",
      "run",
      "--rm",
      "--platform",
      "linux/amd64",
      "--volume",
      `${repositoryRoot}:/workspace`,
      "--volume",
      "tasknotes-windows-cross-nuget:/root/.nuget/packages",
      "--workdir",
      workdir,
      image,
      "scripts/cross-build.sh",
    ],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    process.exit(exitCode);
  }

  const outputDirectory = path.join(packageRoot, "AppPackages", "cross");
  const packages = await Array.fromAsync(
    new Bun.Glob("**/TaskNotes.Windows.App_*.msix").scan({
      cwd: outputDirectory,
      onlyFiles: true,
    }),
  );
  const [appPackage] = packages;
  if (appPackage === undefined) {
    throw new Error(`No TaskNotes MSIX was produced in ${outputDirectory}.`);
  }

  const standaloneExe = path.join(
    packageRoot,
    "AppPackages",
    "win-x64-standalone",
    "TaskNotes.Windows.App.exe",
  );
  if (!(await Bun.file(standaloneExe).exists())) {
    throw new Error(
      `Standalone executable was not produced at ${standaloneExe}.`,
    );
  }

  await Bun.write(
    Bun.stdout,
    `${path.join(outputDirectory, appPackage)}\n${standaloneExe}\n`,
  );
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
