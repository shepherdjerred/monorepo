import { homedir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { main } from "../bin/executable_update.ts";
import { run, type Command } from "../bin/update-command.ts";

test("propagates a failed command exit code", async () => {
  await expect(
    run({ executable: process.execPath, args: ["-e", "process.exit(17)"] }),
  ).rejects.toThrow(
    `[${process.execPath} -e process.exit(17)] exited with code 17`,
  );
});

test("stops before maintenance commands when chezmoi update fails", async () => {
  const commands: Command[] = [];
  const failedCommand: Command = {
    executable: "chezmoi",
    args: ["update", "--init"],
  };

  await expect(
    main(async (command) => {
      commands.push(command);
      if (command.executable === "chezmoi") {
        throw new Error("chezmoi failed");
      }
    }),
  ).rejects.toThrow("chezmoi failed");

  expect(commands).toEqual([failedCommand]);
});

test("regenerates chezmoi config during update without a redundant apply", async () => {
  const commands: Command[] = [];

  await main(async (command) => {
    commands.push(command);
  }, "linux");

  expect(commands).toContainEqual({
    executable: "chezmoi",
    args: ["update", "--init"],
  });
  expect(commands).not.toContainEqual({
    executable: "chezmoi",
    args: ["apply"],
  });
});

test("updates Homebrew without exporting installed state to the managed Brewfile", async () => {
  const commands: Command[] = [];
  await main(async (command) => {
    commands.push(command);
  }, "linux");

  expect(commands.filter((command) => command.executable === "brew")).toEqual([
    { executable: "brew", args: ["update"] },
    { executable: "brew", args: ["upgrade"] },
  ]);
  expect(commands.flatMap((command) => command.args).join("\n")).not.toContain(
    "write_brewfile.sh",
  );
  expect(commands).toContainEqual({
    executable: "toolkit",
    args: ["browser", "upgrade"],
  });
});

test("refreshes the configured macOS Toolkit checkout before its browser runtime and final status", async () => {
  const commands: Command[] = [];
  await main(
    async (command) => {
      commands.push(command);
    },
    "darwin",
    async () => "/checkout/packages/dotfiles",
  );

  const localBin = path.join(homedir(), ".local", "bin");
  expect(commands.slice(-3)).toEqual([
    {
      executable: "bun",
      args: ["run", "install:local", "--if-stale"],
      cwd: "/checkout/packages/toolkit",
    },
    {
      executable: path.join(localBin, "toolkit"),
      args: ["browser", "upgrade"],
    },
    { executable: path.join(localBin, "update-status"), args: [] },
  ]);
});

test("reports macOS status and preserves a failed Toolkit install without upgrading its browser", async () => {
  const commands: Command[] = [];
  await expect(
    main(
      async (command) => {
        commands.push(command);
        if (command.executable === "bun")
          throw new Error("Toolkit source checkout is dirty");
      },
      "darwin",
      async () => "/checkout/packages/dotfiles",
    ),
  ).rejects.toThrow("Toolkit source checkout is dirty");

  expect(commands.at(-1)?.executable).toBe(
    path.join(homedir(), ".local", "bin", "update-status"),
  );
  expect(commands.some(({ args }) => args[0] === "browser")).toBe(false);
});
