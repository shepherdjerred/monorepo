import path from "node:path";

const BATCH_SHIM_PATTERN = /\.(?:cmd|bat)$/iu;
const MISE_SHIM_DIR_PATTERN = /[/\\]mise[/\\]shims[/\\]/iu;

export function isBatchShimPath(executablePath: string): boolean {
  return BATCH_SHIM_PATTERN.test(executablePath);
}

export function hasMultilineArg(args: readonly string[]): boolean {
  return args.some((arg) => arg.includes("\r") || arg.includes("\n"));
}

async function isMiseBatchShim(executablePath: string): Promise<boolean> {
  if (MISE_SHIM_DIR_PATTERN.test(executablePath)) {
    return true;
  }
  try {
    const header = await Bun.file(executablePath).slice(0, 512).text();
    return header
      .split(/\r?\n/u)
      .slice(0, 5)
      .some((line) =>
        line.trim().toLowerCase().startsWith("rem mise generated shim"),
      );
  } catch {
    return false;
  }
}

export type MiseWhichRunner = (
  misePath: string,
  executable: string,
  cwd: string | undefined,
  env: Record<string, string | undefined>,
) => Promise<string | null>;

export async function defaultMiseWhich(options: {
  readonly misePath: string;
  readonly executable: string;
  readonly cwd: string | undefined;
  readonly env: Record<string, string | undefined>;
  readonly sanitizePath: (
    pathValue: string,
    home: string | undefined,
  ) => string;
}): Promise<string | null> {
  const sanitizedEnv = { ...options.env };
  delete sanitizedEnv["OP_SERVICE_ACCOUNT_TOKEN"];
  if (sanitizedEnv["PATH"] !== undefined) {
    sanitizedEnv["PATH"] = options.sanitizePath(
      sanitizedEnv["PATH"],
      options.env["HOME"],
    );
  }
  try {
    const child = Bun.spawn([options.misePath, "which", options.executable], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: sanitizedEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    if (exitCode !== 0) return null;
    const resolved = stdout.trim();
    return resolved.length > 0 ? resolved : null;
  } catch {
    return null;
  }
}

export async function unwrapWindowsBatchShim(options: {
  readonly found: string;
  readonly executable: string;
  readonly env: Record<string, string | undefined>;
  readonly cwd: string | undefined;
  readonly lookupMise: () => string | null;
  readonly runMiseWhich: MiseWhichRunner;
}): Promise<string> {
  if (!isBatchShimPath(options.found)) {
    return options.found;
  }
  if (!(await isMiseBatchShim(options.found))) {
    return options.found;
  }
  const misePath = options.lookupMise();
  if (misePath === null) {
    return options.found;
  }
  const unwrapped = await options.runMiseWhich(
    misePath,
    options.executable,
    options.cwd,
    options.env,
  );
  if (unwrapped === null || unwrapped.length === 0) {
    return options.found;
  }
  return path.isAbsolute(unwrapped)
    ? unwrapped
    : path.resolve(options.cwd ?? process.cwd(), unwrapped);
}
