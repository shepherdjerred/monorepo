import { readFile } from "node:fs/promises";
import { parseArgs as parseCliArgs } from "node:util";
import {
  ObsidianVaultSchema,
  ObsidianWriteModeSchema,
  type ObsidianVault,
  type ObsidianWriteMode,
} from "@shepherdjerred/iris-protocol/approvals";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";

type ParsedObsidianArgs = {
  readonly vault: ObsidianVault;
  readonly relativePath: string;
  readonly mode: ObsidianWriteMode;
  readonly reason: string;
  readonly filePath?: string;
  readonly inlineContent?: string;
  readonly useStdin: boolean;
};

const USAGE_TEXT = [
  "Usage:",
  '  iris-obsidian write <relative-path.md> (--file <draft> | --content <text> | --stdin) [--vault main|pinterest] [--mode create|overwrite|append] --reason "<why>"',
  '  iris-obsidian append <relative-path.md> (--file <draft> | --content <text> | --stdin) [--vault main|pinterest] --reason "<why>"',
].join("\n");

function usage(exitCode = 2): never {
  if (exitCode === 0) process.stdout.write(`${USAGE_TEXT}\n`);
  else console.error(USAGE_TEXT);
  process.exit(exitCode);
}

function readCliTokens(argv: readonly string[]) {
  try {
    return parseCliArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        vault: { type: "string" },
        mode: { type: "string" },
        reason: { type: "string" },
        file: { type: "string" },
        content: { type: "string" },
        stdin: { type: "boolean", default: false },
      },
    });
  } catch {
    usage();
  }
}

function parseObsidianCli(argv: readonly string[]): ParsedObsidianArgs {
  const parsed = readCliTokens(argv);
  const [sub, relativePath] = parsed.positionals;
  if (relativePath === undefined || relativePath === "") usage();
  if (sub !== "write" && sub !== "append") usage();

  const vaultResult = ObsidianVaultSchema.safeParse(
    parsed.values.vault ?? "main",
  );
  const modeResult = ObsidianWriteModeSchema.safeParse(
    parsed.values.mode ?? (sub === "append" ? "append" : "overwrite"),
  );
  const reason = (parsed.values.reason ?? "").trim();
  const filePath = parsed.values.file;
  const inlineContent = parsed.values.content;
  const useStdin = parsed.values.stdin;

  const sources = [
    filePath !== undefined,
    inlineContent !== undefined,
    useStdin,
  ].filter(Boolean).length;
  if (
    sources !== 1 ||
    reason === "" ||
    !vaultResult.success ||
    !modeResult.success
  ) {
    usage();
  }

  return {
    vault: vaultResult.data,
    relativePath,
    mode: modeResult.data,
    reason,
    ...(filePath === undefined ? {} : { filePath }),
    ...(inlineContent === undefined ? {} : { inlineContent }),
    useStdin,
  };
}

async function resolveContent(parsed: ParsedObsidianArgs): Promise<string> {
  if (parsed.filePath !== undefined) {
    return readFile(parsed.filePath, "utf8");
  }
  if (parsed.inlineContent !== undefined) {
    return parsed.inlineContent;
  }
  return new Response(Bun.stdin.stream()).text();
}

const rawArgv = process.argv.slice(2);
if (rawArgv.includes("--help") || rawArgv.includes("-h")) {
  usage(0);
}
const parsed = parseObsidianCli(rawArgv);
const content = await resolveContent(parsed);

await invokeBrokerCli((ctx) => ({
  action: "obsidian_write",
  sessionId: ctx.sessionId,
  ...(ctx.toolCallId === undefined ? {} : { toolCallId: ctx.toolCallId }),
  idempotencyKey: ctx.idempotencyKey,
  vault: parsed.vault,
  relativePath: parsed.relativePath,
  mode: parsed.mode,
  content,
  reason: parsed.reason,
}));
