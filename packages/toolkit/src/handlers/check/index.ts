import path from "node:path";
import { repoRoot } from "#lib/deployed/git.ts";

const HELP_TEXT = `
toolkit check - Run repository conformance and convention gates

Usage:
  toolkit check conventions [--json] [--gate <id>]

Subcommands:
  conventions    Run the unified Capability Matrix platform conventions gate
                 (errors, otel, flags, analytics, console, onepassword, cdk8s, scheduler)

Options:
  --json         Emit machine-readable JSON report
  --gate <id>    Run only one gate (errors|otel|flags|analytics|console|onepassword|cdk8s|scheduler)
  --help, -h     Print this help
`;

export type CheckCommandDeps = {
  readonly resolveRepoRoot?: () => Promise<string | null>;
  readonly runScript?: (cmd: readonly string[], cwd: string) => Promise<number>;
};

async function defaultRunScript(
  cmd: readonly string[],
  cwd: string,
): Promise<number> {
  const proc = Bun.spawn([...cmd], {
    cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return proc.exited;
}

export async function runCheckCommand(
  subcommand: string | undefined,
  args: readonly string[],
  deps: CheckCommandDeps = {},
): Promise<number> {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help"
  ) {
    console.log(HELP_TEXT.trim());
    return 0;
  }

  if (subcommand !== "conventions") {
    console.error(`Unknown check subcommand: ${subcommand}`);
    console.log(HELP_TEXT.trim());
    return 2;
  }

  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP_TEXT.trim());
    return 0;
  }

  const root = await (deps.resolveRepoRoot ?? repoRoot)();
  if (root === null) {
    console.error(
      "Not inside the monorepo checkout — toolkit check conventions must run inside the repository.",
    );
    return 2;
  }

  const scriptPath = path.join(
    root,
    "scripts/checks/platform-conventions/index.ts",
  );
  const run = deps.runScript ?? defaultRunScript;
  return run(["bun", "--no-install", scriptPath, ...args], root);
}

export async function handleCheckCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  const exitCode = await runCheckCommand(subcommand, args);
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
