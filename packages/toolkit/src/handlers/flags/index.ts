import { parseArgs } from "node:util";
import { resolveCredentials } from "#lib/credentials.ts";
import {
  flagsBaseUrl,
  runFlags,
  type FlagsIo,
  type FlagsOptions,
} from "#lib/flags/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";

export async function resolveFlagsMachineToken(
  requested: boolean,
  resolve: (names: readonly string[]) => Promise<void> = resolveCredentials,
): Promise<string | undefined> {
  if (!requested) return undefined;
  const existing = Bun.env["FLAGS_MACHINE_TOKEN"];
  if (existing === undefined || existing.length === 0) {
    await resolve(["FLAGS_MACHINE_TOKEN"]);
  }
  const token = Bun.env["FLAGS_MACHINE_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error(
      "FLAGS_MACHINE_TOKEN is not set. --machine needs the brokered operator token.",
    );
  }
  return token;
}

export function parseFlagsCommandArgs(
  subcommand: string | undefined,
  args: readonly string[],
): {
  readonly positionals: readonly string[];
  readonly url: string | undefined;
  readonly machine: boolean;
  readonly helpOnly: boolean;
  readonly options: FlagsOptions;
} {
  const parsed = parseArgs({
    args: [...args],
    options: {
      json: { type: "boolean", default: false },
      url: { type: "string" },
      file: { type: "string" },
      machine: { type: "boolean", default: false },
      status: { type: "string" },
      deployment: { type: "string" },
      overdue: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const helpOnly =
    parsed.values.help ||
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h";
  let positionals: readonly string[];
  if (parsed.values.help) {
    positionals = ["--help"];
  } else if (subcommand === undefined) {
    positionals = parsed.positionals;
  } else {
    positionals = [subcommand, ...parsed.positionals];
  }
  return {
    positionals,
    url: parsed.values.url,
    machine: parsed.values.machine,
    helpOnly,
    options: {
      json: parsed.values.json,
      file: parsed.values.file,
      status: parsed.values.status,
      deployment: parsed.values.deployment,
      overdue: parsed.values.overdue,
    },
  };
}

export async function handleFlagsCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  const parsed = parseFlagsCommandArgs(subcommand, args);
  const config = await loadToolkitConfig();
  const baseUrl = flagsBaseUrl(parsed.url ?? (await config.value("flagsUrl")));
  const token = await resolveFlagsMachineToken(
    parsed.machine && !parsed.helpOnly,
  );
  const io: FlagsIo = {
    fetch,
    stdout: (line) => {
      console.log(line);
    },
    stderr: (line) => {
      console.error(line);
    },
    readFile: (path) => Bun.file(path).text(),
    baseUrl,
    token,
  };
  const code = await runFlags(parsed.positionals, io, parsed.options);
  if (code !== 0) process.exit(code);
}
