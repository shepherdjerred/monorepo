#!/usr/bin/env bun

import { homedir } from "node:os";
import path from "node:path";

import { run, type Command, type RunCommand } from "./update-command.ts";

const aptCommands: Command[] = [
  { executable: "sudo", args: ["apt", "update"] },
  { executable: "sudo", args: ["apt", "upgrade", "-y"] },
  { executable: "sudo", args: ["apt", "autoremove", "-y"] },
];

// Parallel commands (can run concurrently)
const parallelCommands: Command[] = [
  { executable: "mise", args: ["upgrade"] },
  { executable: "fish", args: ["-c", "fisher update"] },
  { executable: "fish", args: ["-c", "fish_update_completions"] },
  { executable: "nvim", args: ["--headless", "+Lazy! sync", "+qa"] },
];

// Sequential command chains (each array runs in order)
async function updateBrew(runCommand: RunCommand): Promise<void> {
  await runCommand({ executable: "brew", args: ["update"] });
  await runCommand({ executable: "brew", args: ["upgrade"] });
}

async function chezmoiSource(): Promise<string> {
  const proc = Bun.spawn(["chezmoi", "source-path"], {
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const output = await proc.stdout.text();
  const source = output.trim();
  const exitCode = await proc.exited;
  if (exitCode !== 0 || !path.isAbsolute(source)) {
    throw new Error(
      "chezmoi source-path did not return an absolute source directory",
    );
  }
  return source;
}

export async function main(
  runCommand: RunCommand = run,
  platform = process.platform,
  sourcePath: () => Promise<string> = chezmoiSource,
): Promise<void> {
  // Regenerate configuration from the pulled template with the recorded profile.
  await runCommand({ executable: "chezmoi", args: ["update", "--init"] });
  if (platform === "linux") {
    for (const command of aptCommands) await runCommand(command);
  }

  const darwin = platform === "darwin";
  const completed = ["dotfiles", ...(platform === "linux" ? ["APT"] : [])];
  async function complete(label: string, work: Promise<void>): Promise<void> {
    await work;
    completed.push(label);
  }
  const results = await Promise.allSettled([
    ...parallelCommands.map((command) =>
      complete(
        [command.executable, ...command.args].join(" "),
        runCommand(command),
      ),
    ),
    complete("Homebrew", updateBrew(runCommand)),
    ...(darwin
      ? []
      : [
          complete(
            "Toolkit browser",
            runCommand({ executable: "toolkit", args: ["browser", "upgrade"] }),
          ),
        ]),
  ]);
  const failures = results.flatMap((result): unknown[] =>
    result.status === "rejected" ? [result.reason] : [],
  );

  if (darwin) {
    const localBin = path.join(homedir(), ".local", "bin");
    try {
      await runCommand({
        executable: "bun",
        args: ["run", "install:local", "--if-stale"],
        cwd: path.resolve(await sourcePath(), "..", "toolkit"),
      });
      completed.push("Toolkit build check");
      await complete(
        "Toolkit browser",
        runCommand({
          executable: path.join(localBin, "toolkit"),
          args: ["browser", "upgrade"],
        }),
      );
    } catch (error) {
      failures.push(error);
    }
    try {
      await runCommand({
        executable: path.join(localBin, "update-status"),
        args: [],
      });
    } catch (error) {
      failures.push(error);
    }
  }

  console.log(`[update] Completed: ${completed.toSorted().join(", ")}`);
  if (failures.length > 0) {
    throw new AggregateError(failures, failures.map(String).join("\n"));
  }
}

if (import.meta.main) await main();
