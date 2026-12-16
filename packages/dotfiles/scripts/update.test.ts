import { afterEach, beforeEach, expect, test } from "vitest";
import { main, run, type Command } from "../bin/executable_update.ts";

const workstation = async () => "workstation";
let savedHome: string | undefined;

beforeEach(() => {
  savedHome = Bun.env["HOME"];
  Bun.env["HOME"] ??= "/tmp/dotfiles-update-test-home";
});

afterEach(() => {
  if (savedHome === undefined) {
    Reflect.deleteProperty(Bun.env, "HOME");
  } else {
    Bun.env["HOME"] = savedHome;
  }
});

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
    }, workstation),
  ).rejects.toThrow("chezmoi failed");

  expect(commands).toEqual([failedCommand]);
});

test("regenerates chezmoi config during update without a redundant apply", async () => {
  const commands: Command[] = [];

  await main(async (command) => {
    commands.push(command);
  }, workstation);

  expect(commands).toContainEqual({
    executable: "chezmoi",
    args: ["update", "--init"],
  });
  expect(commands).not.toContainEqual({
    executable: "chezmoi",
    args: ["apply"],
  });
});

function isBrewfileExport(command: Command): boolean {
  return command.args.some((arg) => arg.endsWith("/bin/write_brewfile.sh"));
}

test("exports the Brewfile on workstations only", async () => {
  const workstationCommands: Command[] = [];
  await main(async (command) => {
    workstationCommands.push(command);
  }, workstation);
  expect(workstationCommands.some((command) => isBrewfileExport(command))).toBe(
    true,
  );

  for (const profile of ["agent-host", "assistant-host"]) {
    const hostCommands: Command[] = [];
    await main(
      async (command) => {
        hostCommands.push(command);
      },
      async () => profile,
    );
    expect(hostCommands.some((command) => isBrewfileExport(command))).toBe(
      false,
    );
  }
});
