/**
 * Classifies Minecraft console commands. The daemon's live guard and Iris's
 * approval gate share it, so a command that needs no approval is exactly one
 * the daemon runs as a read.
 */
export type CommandClass = "read" | "write" | "dangerous" | "block";

/** Commands that only read state. Anything not listed is a write. */
const READ_COMMANDS = new Set([
  "list",
  "help",
  "?",
  "plugins",
  "pl",
  "version",
  "ver",
  "about",
  "tps",
  "mspt",
  "seed",
  "locate",
  "whitelist list",
  "banlist",
  "datapack list",
  "scoreboard players list",
  "scoreboard players get",
  "scoreboard objectives list",
  "worldborder get",
  "time query",
  "tick query",
  "data get",
  "co lookup",
  "co l",
  "co inspect",
  "co i",
  "co status",
  "co help",
  "lp info",
  "lp user",
  "mv list",
  "mv info",
]);

/** Commands that can take the server down, wipe entities or revert history. */
const DANGEROUS_COMMANDS = new Set([
  "stop",
  "restart",
  "reload",
  "kill",
  "op",
  "deop",
  "ban",
  "ban-ip",
  "whitelist off",
  "whitelist remove",
  "save-off",
  "co rollback",
  "co rb",
  "co restore",
  "co rs",
  "co purge",
  "mv delete",
  "mv remove",
  "mv regen",
  "lp user",
  "lp group",
  "worldborder set",
  "gamerule",
]);

/** Console commands that change blocks; live block edits go through we/paste. */
const BLOCK_COMMANDS = new Set([
  "fill",
  "setblock",
  "clone",
  "place",
  "fillbiome",
]);

function words(command: string): string[] {
  return command
    .trim()
    .replace(/^\/+/u, "")
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .map((word) =>
      word.toLowerCase().replace(/^(?:\/(?!\/))?(?:minecraft:)?/u, ""),
    );
}

function matches(set: ReadonlySet<string>, parts: readonly string[]): boolean {
  for (let length = Math.min(parts.length, 3); length > 0; length -= 1) {
    if (set.has(parts.slice(0, length).join(" "))) {
      return true;
    }
  }
  return false;
}

/** `execute` words that change state themselves, whatever `run` leads to. */
const EXECUTE_SIDE_EFFECTS = new Set(["store", "summon", "function"]);

/**
 * `execute … run X` classifies X. A name in the condition may itself be `run`
 * (`execute if score run list = a b run op Steve`), so it is a read only when
 * what follows every `run` is one. A nested `execute` adds nothing of its own:
 * this scan already covers its words, which keeps the work linear.
 */
function classifyExecute(parts: readonly string[]): CommandClass {
  const classes = parts.flatMap((part, index) =>
    part === "run" && parts[index + 1] !== "execute"
      ? [classifyWords(parts.slice(index + 1, index + 1 + LONGEST_SHAPE + 1))]
      : [],
  );
  // With no `run`, `execute if/unless …` only tests its condition.
  const [first = "read"] = classes;
  const inner =
    first === "read"
      ? (classes.find((kind) => kind !== "read") ?? "read")
      : first;
  return inner === "read" &&
    parts.some((part) => EXECUTE_SIDE_EFFECTS.has(part))
    ? "write"
    : inner;
}

/** Words in the longest shape matched below: `lp user <name> parent info`. */
const LONGEST_SHAPE = 5;

/** Classifies a command other than `execute` from its first words. */
function classifyWords(parts: readonly string[]): CommandClass {
  if (parts[0]?.startsWith("//") === true) {
    return "block";
  }
  // LuckPerms reads (`lp user <name> info`) sit under the dangerous `lp user`.
  // Match the whole shape: `lp user <name> parent add info` is a write.
  if (
    /^lp (?:user|group|track) \S+(?: (?:permission|parent|meta))? info$/u.test(
      parts.join(" "),
    )
  ) {
    return "read";
  }
  if (matches(DANGEROUS_COMMANDS, parts)) {
    return "dangerous";
  }
  if (matches(BLOCK_COMMANDS, parts)) {
    return "block";
  }
  return matches(READ_COMMANDS, parts) ? "read" : "write";
}

/** Classifies a console (or actor) command. */
export function classifyCommand(command: string): CommandClass {
  const trimmed = command.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("/ /")) {
    return "block";
  }
  const parts = words(trimmed);
  return parts[0] === "execute" ? classifyExecute(parts) : classifyWords(parts);
}
