import { mkdir } from "node:fs/promises";
import path from "node:path";

const packageRoot = path.resolve(import.meta.dir, "..");
await mkdir(path.join(packageRoot, "artifacts", "mutation"), {
  recursive: true,
});

async function run(command: [string, ...string[]], cwd: string): Promise<void> {
  const child = Bun.spawn(command, {
    cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(
      `${command.join(" ")} exited with status ${String(exitCode)}.`,
    );
  }
}

await run(
  [process.execPath, "scripts/dotnet.ts", "tool", "restore"],
  packageRoot,
);
await run(
  [
    process.execPath,
    "scripts/dotnet.ts",
    "stryker",
    "--config-file",
    "stryker-config.json",
  ],
  packageRoot,
);
