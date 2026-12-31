#!/usr/bin/env bun

import path from "node:path";
import {
  runCliWithErrorReporting,
  safeCliOperation,
} from "@shepherdjerred/console-server";
import {
  optionalCredentialsFor,
  requiredCredentialsFor,
} from "#lib/credential-commands.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import { missingDefaultTokensError } from "#lib/discord/identity.ts";
import { runGitSpiceInvocation } from "#lib/git-spice/run.ts";
import {
  buildPassthroughInvocation,
  isCredentialFreePassthrough,
  runPassthrough,
} from "#lib/passthrough.ts";
import {
  toolkitVersionOutput,
  warnIfInstalledBinaryStale,
} from "#lib/version/staleness.ts";
import {
  handleWoodpeckerPipelineLsJson,
  handleWoodpeckerPipelineShowJson,
  isWoodpeckerPipelineLsJson,
  isWoodpeckerPipelineShowJson,
} from "#lib/woodpecker/pipeline-ls.ts";
import { SUBCOMMAND_HANDLERS } from "./subcommand-handlers.ts";
import { printUsage } from "./usage.ts";

const TOOLKIT_VERSION = "0.1.0";

const LAZY_CREDENTIAL_COMMANDS = new Set(
  "check ci merge deploy pr gsc pinterest bing edge perf insights monarch finance ha storm-forum".split(
    " ",
  ),
);

async function resolveOptionalCredentials(
  names: readonly string[],
): Promise<void> {
  if (names.length === 0) return;
  try {
    await resolveCredentials(names);
  } catch {
    // Optional credentials (e.g. workstation browser heartbeats) degrade
    // cleanly when a host has no 1Password service-account enrollment.
  }
}

/**
 * Brokered credentials resolve into Bun.env just in time; passthrough
 * children inherit exactly the assembled env. Discord proceeds when either
 * identity resolves since bot and user tokens serve different commands.
 * `daemon status`/`stop` never resolve: they only read daemon state.
 */
async function resolveCommandCredentials(
  command: string,
  args: readonly string[],
): Promise<void> {
  const subcommand = args[1];
  // Commands that validate help and arguments before lazily resolving credentials.
  if (LAZY_CREDENTIAL_COMMANDS.has(command)) {
    return;
  }
  if (
    command === "discord" &&
    subcommand === "daemon" &&
    (args[2] === "status" || args[2] === "stop")
  ) {
    return;
  }
  if (command !== "discord") {
    const commandArgs = args.slice(1);
    await resolveCredentials(
      requiredCredentialsFor(command, subcommand, Bun.env, commandArgs),
    );
    await resolveOptionalCredentials(
      optionalCredentialsFor(command, subcommand, commandArgs),
    );
    return;
  }
  const names = requiredCredentialsFor(
    command,
    subcommand,
    Bun.env,
    args.slice(1),
  );
  const failures: unknown[] = [];
  for (const name of names) {
    try {
      await resolveCredentials([name]);
    } catch (error) {
      failures.push(error);
    }
  }
  if (names.length > 0 && failures.length === names.length) {
    throw missingDefaultTokensError(failures);
  }
}

type BrokeredFn = (args: readonly string[]) => Promise<number>;
const BROKERED: Readonly<Record<string, BrokeredFn>> = {
  talosctl: (a) =>
    import("./commands/brokered/talosctl.ts").then((m) => m.runTalosctl(a)),
  turbo: (a) =>
    import("./commands/brokered/turbo.ts").then((m) => m.runTurbo(a)),
  run: (a) =>
    import("./commands/brokered/run.ts").then((m) => m.runWithCredentials(a)),
  credentials: (a) =>
    import("./commands/brokered/credentials.ts").then((m) =>
      m.runCredentialsCommand(a),
    ),
  kube: (a) => {
    if (a[0] === "credential")
      return import("./commands/brokered/kube-credential.ts").then((m) =>
        m.runKubeCredential(a.slice(1)),
      );
    console.error("Usage: toolkit kube credential");
    return Promise.resolve(2);
  },
  aws: (a) => {
    if (a[0] === "credential")
      return import("./commands/brokered/aws-credential.ts").then((m) =>
        m.runAwsCredential(a.slice(1)),
      );
    console.error("Usage: toolkit aws credential <PROFILE>");
    return Promise.resolve(2);
  },
};

async function runBrokeredCommand(
  command: string,
  args: readonly string[],
): Promise<number | null> {
  const fn = BROKERED[command];
  return fn === undefined ? null : fn(args);
}

const BUILTINS: Readonly<
  Record<
    string,
    (sub: string | undefined, args: readonly string[]) => Promise<void>
  >
> = {
  support: (subcommand, args) =>
    import("./commands/support.ts").then((module) =>
      module.handleSupportCommand(
        subcommand,
        args.slice(2),
        resolveCredentials,
      ),
    ),
  pr: (s, a) =>
    import("./handlers/pr.ts").then((m) => m.handlePrCommand(s, a.slice(2))),
  deployed: (s, a) =>
    import("./handlers/deployed.ts").then((m) =>
      m.handleDeployedCommand(s, a.slice(1)),
    ),
  screenshot: (s, a) =>
    import("./handlers/screenshot.ts").then((m) =>
      m.handleScreenshotCommand(s, a.slice(1)),
    ),
  audit: (_s, a) =>
    import("./handlers/web-insights/audit.ts").then((m) =>
      m.handleAuditCommand(a.slice(1)),
    ),
};

async function dispatchBuiltinCommand(
  command: string,
  args: readonly string[],
): Promise<void> {
  const subcommand = args[1];
  const loadSubcommandHandler = SUBCOMMAND_HANDLERS.get(command);
  if (loadSubcommandHandler !== undefined) {
    const handler = await loadSubcommandHandler();
    await handler(subcommand, args.slice(2));
    return;
  }
  const builtin = BUILTINS[command];
  if (builtin !== undefined) return builtin(subcommand, args);
  if (command === "screenshot-server") {
    if (subcommand === undefined || args.length !== 2) {
      console.error("Usage: toolkit screenshot-server <package>");
      process.exit(1);
    }
    const mod = await import("./commands/screenshot/server.ts");
    return mod.screenshotServerCommand(subcommand);
  }
  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const invokedBinary = path.win32.basename(process.execPath).toLowerCase();
  if (invokedBinary === "turbo" || invokedBinary === "turbo.exe") {
    const { runTurbo } = await import("./commands/brokered/turbo.ts");
    process.exit(await runTurbo(args));
  }
  const command = args[0];

  if (
    command === "--help" ||
    command === "-h" ||
    command === undefined ||
    command.length === 0
  ) {
    printUsage();
    return;
  }

  if (command === "--version" || command === "version") {
    console.log(toolkitVersionOutput(TOOLKIT_VERSION, args[1]));
    return;
  }

  const brokeredExit = await runBrokeredCommand(command, args.slice(1));
  if (brokeredExit !== null) {
    process.exit(brokeredExit);
  }

  if (!isCredentialFreePassthrough(command, args.slice(1))) {
    await resolveCommandCredentials(command, args);
  }

  if (isWoodpeckerPipelineLsJson(command, args.slice(1))) {
    await handleWoodpeckerPipelineLsJson(args.slice(1));
    return;
  }

  if (isWoodpeckerPipelineShowJson(command, args.slice(1))) {
    await handleWoodpeckerPipelineShowJson(args.slice(1));
    return;
  }

  const passthrough = buildPassthroughInvocation(
    command,
    args.slice(1),
    Bun.env,
  );
  if (passthrough !== null) {
    const code =
      command === "git-spice" || command === "spice"
        ? await runGitSpiceInvocation(passthrough)
        : await runPassthrough(passthrough);
    process.exit(code);
  }

  warnIfInstalledBinaryStale(Bun.env, { args });
  await dispatchBuiltinCommand(command, args);
}

try {
  await runCliWithErrorReporting(
    {
      service: "toolkit",
      component: "cli",
      operation: safeCliOperation(process.argv[2]),
      release: TOOLKIT_VERSION,
    },
    main,
  );
} catch (error: unknown) {
  // Bun expands a logged Error into bundled source lines, which bury the
  // message in a compiled binary. Toolkit's own errors already say what to do.
  if (error instanceof Error && error.message.startsWith("toolkit: ")) {
    console.error(error.message);
  } else {
    console.error("Fatal error:", error);
  }
  process.exit(1);
}
