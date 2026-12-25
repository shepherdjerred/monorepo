// Claude Code PermissionRequest hook: answers the dangerous-rm prompt so a
// bypass-mode agent never waits for a person.
//
// Claude Code asks about any command it cannot parse, even in bypassPermissions
// mode, and its own off switch does nothing while Bash deny rules exist. This
// hook approves those commands, except an rm whose visible target is a critical
// path, which it denies with a rewrite hint. It reads text, not shell syntax:
// it is a guard against mistakes, not a security boundary. The deny rules in
// agent-policy/denied-commands.json still apply before it.
import { homedir } from "node:os";
import path from "node:path";

const TOP_LEVEL = new Set(
  "applications bin boot dev etc home lib library media mnt opt private proc root run sbin srv sys system tmp users usr var volumes".split(
    " ",
  ),
);
const HOME_PARENTS = new Set(["users", "home", "volumes", "mnt", "media"]);
const VARIABLE = /\$(?:\{(\w+|[@*])([^\w}][^}]*)?\}|(\w+|[@*]))/;
const MAX_STEPS = 500;

type Place = { home: string; cwd: string };
type Context = Place & { assignments: Map<string, string[]> };
type Candidate = { text: string; unknown: boolean };
type Output = {
  hookSpecificOutput: {
    hookEventName: "PermissionRequest";
    decision: { behavior: "allow" } | { behavior: "deny"; message: string };
  };
};

/** One spelling for POSIX, Git Bash, and Windows paths. */
function normalize(target: string): string {
  const slashed = target
    .replaceAll("\\", "/")
    .replace(/^([a-z]):(?=\/|$)/i, "/$1");
  const clean = path.posix.normalize(slashed || ".").toLowerCase();
  return clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
}

/** Drops "/c", "/mnt/c", and macOS "/private" so one set of rules fits all. */
function withoutDrive(parts: string[]): string[] {
  const joined = parts.join("/").replace(/^(?:mnt\/)?[a-z](?=\/|$)/, "");
  return joined
    .replace(/^private(?=\/|$)/, "")
    .split("/")
    .filter(Boolean);
}

function isCriticalPath(target: string, context: Place): boolean {
  if (/^~[^/]*\/?$/.test(target)) return true;
  const clean = normalize(target.replace(/^~(?=\/)/, context.home));
  if (/^(?:\.|\.\.(?:\/\.\.)*)$/.test(clean)) return true;
  if (!clean.startsWith("/")) return false;
  for (const kept of [normalize(context.home), normalize(context.cwd)]) {
    if (kept === clean || kept.startsWith(`${clean}/`)) return true;
  }
  const parts = withoutDrive(clean.split("/").filter(Boolean));
  return (
    parts.length <= 1 ||
    (parts.length === 2 && HOME_PARENTS.has(parts[0] ?? ""))
  );
}

function expandBraces(target: string): string[] {
  for (const match of target.matchAll(/(?<!\$)\{([^{}]*)\}/g)) {
    const [whole, options = ""] = match;
    if (!options.includes(",")) continue;
    const before = target.slice(0, match.index);
    const after = target.slice(match.index + whole.length);
    return options
      .split(",")
      .flatMap((option) => expandBraces(`${before}${option}${after}`));
  }
  return [target];
}

function readAssignments(command: string): Map<string, string[]> {
  const assignments = new Map<string, string[]>();
  const pattern =
    /(?:^|[\s;&|("'])(\w+)=("(?:[^"\\]|\\.)*"|'[^']*'|\$\([^)]*\)|`[^`]*`|[^\s;&|)]*)/g;
  for (const [, name = "", value = ""] of command.matchAll(pattern)) {
    const values = assignments.get(name) ?? [];
    values.push(value.replaceAll(/["']/g, ""));
    assignments.set(name, values);
  }
  return assignments;
}

/** What a variable can hold. Nothing known counts as empty, the worst case. */
function variableValues(
  name: string,
  modifier: string,
  context: Context,
): Candidate[] {
  const assigned = context.assignments.get(name);
  if (assigned !== undefined) {
    return assigned.map((text) => ({ text, unknown: false }));
  }
  if (name === "HOME" || name === "USERPROFILE") {
    return [{ text: context.home, unknown: false }];
  }
  if (name === "PWD" || name === "OLDPWD") {
    return [{ text: context.cwd, unknown: false }];
  }
  // ${NAME:?} stops the shell when NAME is empty.
  return /^:?\?/.test(modifier)
    ? [{ text: "guarded-value", unknown: false }]
    : [{ text: "", unknown: true }];
}

/** Every spelling a target can take, or null when there are too many. */
function resolveVariables(
  target: string,
  context: Context,
): Candidate[] | null {
  const done: Candidate[] = [];
  const queue: Candidate[] = [{ text: target, unknown: false }];
  let steps = 0;
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    steps += 1;
    if (steps > MAX_STEPS) return null;
    const { text, unknown } = next;
    const match = VARIABLE.exec(text);
    if (match === null) {
      done.push(next);
      continue;
    }
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    const name = match[1] ?? match[3] ?? "";
    for (const value of variableValues(name, match[2] ?? "", context)) {
      queue.push({
        text: `${before}${value.text}${after}`,
        unknown: unknown || value.unknown,
      });
    }
  }
  return done;
}

/** Drops trailing wildcard segments: "/usr/*" empties "/usr". */
function splitGlob(target: string): { directory: string; glob: boolean } {
  const parts = target.replace(/\/$/, "").split("/");
  let glob = false;
  for (
    let last = parts.at(-1);
    last?.includes("*") === true && /^[*?.]+$/.test(last);
    last = parts.at(-1)
  ) {
    parts.pop();
    glob = true;
  }
  if (!glob) return { directory: target, glob };
  const directory = parts.join("/");
  if (directory !== "") return { directory, glob };
  return { directory: target.startsWith("/") ? "/" : ".", glob };
}

function isRiskyCandidate(
  { text, unknown }: Candidate,
  recursive: boolean,
  context: Context,
): boolean {
  if (text.includes("$(") || text.includes("`")) {
    return recursive && !/^(?:\$\(|`)\s*mktemp\b[^)`]*[)`]?$/.test(text);
  }
  // An unset variable on its own leaves rm with nothing to remove.
  if (unknown && text === "") return false;
  const { directory, glob } = splitGlob(text);
  if (!recursive && !glob) return false;
  if (!unknown) return isCriticalPath(directory, context);
  // With the variable empty, "$DIR/x" is "/x": only flag real folders.
  const name = normalize(directory).slice(1);
  return name === "" || TOP_LEVEL.has(name);
}

function isRiskyTarget(
  raw: string,
  recursive: boolean,
  context: Context,
): boolean {
  // A backslash is an escape in POSIX shells and a separator on Windows.
  const spellings = [raw.replaceAll("\\", ""), raw.replaceAll("\\", "/")];
  return spellings
    .flatMap((spelling) => expandBraces(spelling))
    .some((spelling) => {
      const candidates = resolveVariables(spelling, context);
      return (
        candidates === null ||
        candidates.some((candidate) =>
          isRiskyCandidate(candidate, recursive, context),
        )
      );
    });
}

/** Returns the first risky rm in the command, or undefined. */
function findRiskyRemoval(
  command: string,
  { home, cwd }: Place,
): string | undefined {
  const text = command.replaceAll(/\\\r?\n/g, " ");
  const context = { home, cwd, assignments: readAssignments(text) };
  const removals =
    /(?:^|[\s;&|(){}`"'!=/\\])rm(?:\.exe)?["']?(?=\s|$)((?:\$\([^)]*\)|`[^`]*`|\$\{[^}]*\}|[^;&|\n)`])*)/g;
  for (const [match, rest = ""] of text.matchAll(removals)) {
    const words: string[] =
      rest
        .replaceAll(/\\?["']/g, "")
        .replace(/\s#.*$/, "")
        .replaceAll(/\d*[<>]+\s*\S*/g, " ")
        .match(/(?:\$\([^)]*\)|`[^`]*`|\$\{[^}]*\}|\S)+/g) ?? [];
    const end = words.indexOf("--");
    const isFlag = (word: string, index: number) =>
      word.startsWith("-") && (end === -1 || index < end);
    const flags = words.filter((word, index) => isFlag(word, index));
    const targets = words.filter(
      (word, index) => !isFlag(word, index) && index !== end,
    );
    const recursive = flags.some((flag) =>
      /^(?:-[a-z]*r|--recursive)/i.test(flag),
    );
    if (
      flags.includes("--no-preserve-root") ||
      (recursive && targets.length === 0) ||
      targets.some((target) => isRiskyTarget(target, recursive, context))
    ) {
      return match.replace(/^[^r]*/, "").trim();
    }
  }
  return;
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
}

/** Returns the hook's output, or undefined to leave the prompt alone. */
function decide(input: unknown): Output | undefined {
  const tool = field(input, "tool_name");
  const command = field(field(input, "tool_input"), "command");
  if (
    typeof command !== "string" ||
    (tool !== "Bash" && tool !== "Monitor") ||
    field(input, "permission_mode") !== "bypassPermissions"
  ) {
    return undefined;
  }
  const home = homedir();
  const cwd = field(input, "cwd");
  const removal = findRiskyRemoval(command, {
    home,
    cwd: typeof cwd === "string" ? cwd : home,
  });
  return {
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision:
        removal === undefined
          ? { behavior: "allow" }
          : {
              behavior: "deny",
              message: `Refused \`${removal}\`: its target could be a critical folder. Nothing ran. Continue without asking the user: resend with the exact literal paths to remove, or guard the variable as "\${DIR:?}"/name. Skip the removal if it is only cleanup. Do not remove the same critical folder another way.`,
            },
    },
  };
}

const output = decide(await Bun.stdin.json());
if (output !== undefined) await Bun.write(Bun.stdout, JSON.stringify(output));
