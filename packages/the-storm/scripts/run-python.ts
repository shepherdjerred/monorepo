export type PythonCandidate = readonly [string, ...string[]];

export type SelectPythonOptions = {
  readonly platform?: NodeJS.Platform;
  readonly which?: (command: string) => string | null;
  readonly probe?: (command: PythonCandidate) => boolean;
};

const WINDOWS_APPS_STUB = /(?:^|[/\\])WindowsApps[/\\]/iu;
const PYTHON3_CHECK =
  "import sys; raise SystemExit(0 if sys.version_info.major == 3 else 1)";

export function isWindowsStoreStub(resolvedPath: string): boolean {
  return WINDOWS_APPS_STUB.test(resolvedPath);
}

function defaultProbe(command: PythonCandidate): boolean {
  const result = Bun.spawnSync([...command, "-c", PYTHON3_CHECK], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  return result.exitCode === 0;
}

export function selectPythonCommand(
  options: SelectPythonOptions = {},
): PythonCandidate {
  const platform = options.platform ?? process.platform;
  const which = options.which ?? ((command: string) => Bun.which(command));
  const probe = options.probe ?? defaultProbe;

  const candidates: readonly PythonCandidate[] =
    platform === "win32"
      ? [["python"], ["py", "-3"], ["python3"]]
      : [["python3"], ["python"]];

  for (const candidate of candidates) {
    const resolved = which(candidate[0]);
    if (resolved === null) continue;
    if (platform === "win32" && isWindowsStoreStub(resolved)) continue;
    if (probe(candidate)) return candidate;
  }

  throw new Error(
    `Could not find a working Python 3 executable (tried ${candidates.map((candidate) => candidate.join(" ")).join(", ")})`,
  );
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const python = selectPythonCommand();
  const result = Bun.spawnSync([...python, ...args], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  process.exit(result.exitCode);
}
