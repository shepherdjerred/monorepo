import { isDeepStrictEqual } from "node:util";
import { asRecord } from "../../../scripts/lib/json.ts";

// Only reviewed, standalone checks. Adding a gate requires checking its callers
// as well as its command. Selection runs before the workspace is installed.
type GatePolicy = ReadonlyMap<
  string,
  {
    readonly commands: readonly string[];
    readonly task?: Readonly<Record<string, unknown>>;
  }
>;

const browserChecks: GatePolicy = new Map([
  [
    "jscpd",
    {
      commands: [
        "bun scripts/tools/jscpd-check.ts",
        "bun scripts/tools/jscpd/index.ts",
      ],
      task: {},
    },
  ],
  [
    "dotnet-metrics-ratchet",
    {
      commands: ["bun scripts/checks/dotnet-metrics/index.ts"],
      task: {
        cache: false,
        dependsOn: ["tasknotes-windows#build"],
        passThroughEnv: ["CI_CHANGED_BASE"],
      },
    },
  ],
]);

// Scout builds the workspaces directly. These checks are not part of the site
// build. Browser selection keeps its own, smaller set of reviewed checks.
const scoutChecks: GatePolicy = new Map([
  ...browserChecks,
  ["gates:submit", { commands: ["bun scripts/gates.ts"] }],
  [
    "toolchain-version-sync",
    {
      commands: ["bun scripts/checks/deps/check-toolchain-version-sync.ts"],
      task: {},
    },
  ],
  [
    "check-tool-pin-age",
    {
      commands: ["bun scripts/checks/tool-pin-age/index.ts"],
      task: { cache: false, passThroughEnv: ["CI_CHANGED_BASE"] },
    },
  ],
  [
    "check-chezmoi-templates",
    {
      commands: ["bun scripts/checks/chezmoi-templates/index.ts"],
      task: { env: ["VERIFY_CHEZMOI_SHA256"] },
    },
  ],
]);

function registrations(
  source: string,
  field: "scripts" | "tasks",
  checks: GatePolicy,
): { gates: Map<string, unknown>; rest: string } | null {
  // Support the full-line comments used in turbo.json. Unfamiliar JSONC syntax
  // or a lossy parse (duplicate keys, rounded numbers, etc.) requires full CI.
  const json =
    field === "tasks"
      ? source
          .split(/\r\n?|\n/u)
          .filter((line) => !/^[ \t]*\/\//u.test(line))
          .join("\n")
      : source;
  const parsed: unknown = JSON.parse(json);
  const compact = json.replaceAll(/("(?:[^"\\]|\\.)*")|[ \t\r\n]+/gu, "$1");
  if (compact.includes('"__proto__"') || JSON.stringify(parsed) !== compact) {
    return null;
  }
  const root = asRecord(parsed);
  const entries = asRecord(root?.[field]);
  if (entries === null) return null;
  const validate = field === "tasks" ? standaloneTask : standaloneScript;
  const gates = new Map<string, unknown>();
  const other = new Map<string, unknown>();
  for (const [key, value] of Object.entries(entries)) {
    const name =
      field === "tasks" ? (key.startsWith("//#") ? key.slice(3) : "") : key;
    if (!validate(name, value, checks)) return null;
    if (checks.has(name)) gates.set(name, value);
    else other.set(key, value);
  }
  return {
    gates,
    rest: JSON.stringify({ ...root, [field]: Object.fromEntries(other) }),
  };
}

function referencesGate(value: string, checks: GatePolicy): boolean {
  return [...checks.keys()].some((gate) => value.includes(gate));
}

function standaloneTask(
  key: string,
  value: unknown,
  checks: GatePolicy,
): boolean {
  const task = asRecord(value);
  if (task === null) return false;
  for (const refs of [task["dependsOn"], task["with"]]) {
    if (refs === undefined) continue;
    if (
      !Array.isArray(refs) ||
      refs.some(
        (ref) =>
          typeof ref !== "string" ||
          ref.trim() === "" ||
          referencesGate(ref, checks),
      )
    ) {
      return false;
    }
  }
  const gate = checks.get(key);
  if (gate === undefined) return true;
  if (gate.task === undefined) return false;
  const { inputs, ...options } = task;
  if (
    !Array.isArray(inputs) ||
    inputs.length === 0 ||
    inputs.some((input) => typeof input !== "string" || input.trim() === "")
  ) {
    return false;
  }
  return isDeepStrictEqual(options, gate.task);
}

function standaloneScript(
  key: string,
  value: unknown,
  checks: GatePolicy,
): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  const allowed = checks.get(key);
  return allowed === undefined
    ? !referencesGate(value, checks)
    : allowed.commands.includes(value);
}

function compare(
  field: "scripts" | "tasks",
  before: string,
  after: string,
  checks: GatePolicy,
) {
  try {
    const prev = registrations(before, field, checks);
    const next = registrations(after, field, checks);
    if (
      prev === null ||
      next === null ||
      prev.rest !== next.rest ||
      [...prev.gates.keys()].some((key) => !next.gates.has(key))
    )
      return null;
    return {
      before: prev.gates,
      after: next.gates,
      changed: !isDeepStrictEqual(prev.gates, next.gates),
    };
  } catch {
    return null;
  }
}

/** The browser selector requires changes to both files for the revision pair. */
export function onlyGateChanges(
  path: "package.json" | "turbo.json",
  before: string,
  after: string,
): boolean {
  const field = path === "turbo.json" ? "tasks" : "scripts";
  return compare(field, before, after, browserChecks)?.changed === true;
}

type RootConfiguration = { readonly manifest: string; readonly turbo: string };

/** Even an input-only edit must have a known command and no build consumer. */
export function onlyScoutGateChanges(
  before: RootConfiguration,
  after: RootConfiguration,
): boolean {
  const scripts = compare(
    "scripts",
    before.manifest,
    after.manifest,
    scoutChecks,
  );
  const tasks = compare("tasks", before.turbo, after.turbo, scoutChecks);
  if (scripts === null || tasks === null || !(scripts.changed || tasks.changed))
    return false;
  return (["before", "after"] as const).every((revision) =>
    [...tasks[revision].keys()].every((name) => scripts[revision].has(name)),
  );
}
