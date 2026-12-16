import { chmod } from "node:fs/promises";
import path from "node:path";

/**
 * Create a cross-platform fake CLI executable inside `dir`.
 *
 * Writes `<name>.script.ts` containing `tsBody` and wraps it in `<name>.cmd` on Windows
 * (`"<bun>" "<script.ts>" %*`) or an executable `#!/bin/sh` script on POSIX.
 */
export async function createFakeCli(
  dir: string,
  name: string,
  tsBody: string,
): Promise<string> {
  const scriptPath = path.join(dir, `${name}.script.ts`);
  await Bun.write(scriptPath, tsBody);

  if (process.platform === "win32") {
    const cmdPath = path.join(dir, `${name}.cmd`);
    await Bun.write(
      cmdPath,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
    );
    return cmdPath;
  }

  const binPath = path.join(dir, name);
  await Bun.write(
    binPath,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`,
  );
  await chmod(binPath, 0o755);
  return binPath;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
