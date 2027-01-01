import type { GuardRequest } from "#src/guard/protocol.ts";

/**
 * Minecraft commands the guard runs. The rest load scenes, scenarios or build
 * programs from a path, which would let a file Iris wrote run with the guard's
 * credentials, or need a desktop or a checkout that the guard doesn't have.
 */
const MC_SUBCOMMANDS = new Set([
  "info",
  "cmd",
  "we",
  "we-undo",
  "region",
  "snapshot",
  "players",
  "registry",
  "events",
  "logs",
  "live",
  "files",
  "evidence",
  "daemon",
  "help",
]);

const DISCORD_SUBCOMMANDS = new Set([
  "whoami",
  "guilds",
  "channels",
  "read",
  "wait",
  "search",
  "dms",
  "saved",
  "send",
  "slash",
  "voice",
  "daemon",
  "help",
]);

const OUTPUT_FLAG = /^(?:-o|--out|--output|--out-dir)(?:=(?<value>.*))?$/su;
/** Flags that read a file or write one somewhere the guard doesn't choose. */
const PATH_FLAG =
  /^--(?:file|artifact-file|map-directory|world-dir|record|dir|token-file)(?:=|$)/u;

/** A plain name: it lands in the empty folder each command runs in. */
function isPlainName(value: string | undefined): boolean {
  return (
    value !== undefined && /^[\w.][\w. -]*$/u.test(value) && value !== ".."
  );
}

function isHelp(args: readonly string[]): boolean {
  return args.length === 0 || ["help", "--help", "-h"].includes(args[0] ?? "");
}

/**
 * Why the guard won't run a command at all, or null. The subcommand must come
 * first, so the guard and toolkit can't read the same words differently.
 */
export function findGuardRefusal(
  request: Pick<GuardRequest, "tool" | "args">,
): string | null {
  const { tool, args } = request;
  if (isHelp(args)) return null;
  const allowed =
    tool === "mc"
      ? MC_SUBCOMMANDS
      : tool === "discord"
        ? DISCORD_SUBCOMMANDS
        : null;
  const subcommand = args[0] ?? "";
  if (allowed !== null && !allowed.has(subcommand)) {
    return `"${tool} ${subcommand}" isn't available to Iris. Put the subcommand first; these work: ${[...allowed].join(", ")}.`;
  }
  if (tool !== "mc") return null;
  for (const [index, arg] of args.entries()) {
    if (PATH_FLAG.test(arg)) {
      return `"${arg}" names a file, and Minecraft commands can't use Iris's files.`;
    }
    const output = OUTPUT_FLAG.exec(arg);
    if (output === null) continue;
    const value = output.groups?.["value"] ?? args[index + 1];
    if (!isPlainName(value)) {
      return `"${value ?? arg}" is not a plain file name.`;
    }
  }
  return null;
}
