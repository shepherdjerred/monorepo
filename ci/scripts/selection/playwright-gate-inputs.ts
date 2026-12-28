import { isDeepStrictEqual } from "node:util";
import { asRecord } from "../../../scripts/lib/json.ts";

// Only reviewed, standalone checks. Adding a gate requires checking its callers
// as well as its command. Selection runs before the workspace is installed.
const commands = new Map<string, readonly string[]>([
  [
    "jscpd",
    ["bun scripts/tools/jscpd-check.ts", "bun scripts/tools/jscpd/index.ts"],
  ],
  ["dotnet-metrics-ratchet", ["bun scripts/checks/dotnet-metrics/index.ts"]],
]);
const rootTasks = new Set([...commands.keys()].map((name) => "//#" + name));

function registrations(
  source: string,
  field: "scripts" | "tasks",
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
  const allowed = field === "tasks" ? rootTasks : commands;
  const gates = new Map<string, unknown>();
  const other = new Map<string, unknown>();
  for (const [key, value] of Object.entries(entries)) {
    if (!validate(key, value)) return null;
    if (allowed.has(key)) gates.set(key, value);
    else other.set(key, value);
  }
  return {
    gates,
    rest: JSON.stringify({ ...root, [field]: Object.fromEntries(other) }),
  };
}

function referencesGate(value: string): boolean {
  return [...commands.keys()].some((gate) => value.includes(gate));
}

function standaloneTask(key: string, value: unknown): boolean {
  const task = asRecord(value);
  if (task === null) return false;
  for (const refs of [task["dependsOn"], task["with"]]) {
    if (refs === undefined) continue;
    if (
      !Array.isArray(refs) ||
      refs.some(
        (ref) =>
          typeof ref !== "string" || ref.trim() === "" || referencesGate(ref),
      )
    ) {
      return false;
    }
  }
  if (!rootTasks.has(key)) return true;
  const { inputs, ...options } = task;
  if (
    !Array.isArray(inputs) ||
    inputs.length === 0 ||
    inputs.some((input) => typeof input !== "string" || input.trim() === "")
  ) {
    return false;
  }
  return isDeepStrictEqual(
    options,
    key === "//#dotnet-metrics-ratchet"
      ? {
          cache: false,
          dependsOn: ["tasknotes-windows#build"],
          passThroughEnv: ["CI_CHANGED_BASE"],
        }
      : {},
  );
}

function standaloneScript(key: string, value: unknown): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  const allowed = commands.get(key);
  return allowed === undefined
    ? !referencesGate(value)
    : allowed.includes(value);
}

/** The caller must prove both root files for the same revision pair. */
export function onlyGateChanges(
  path: "package.json" | "turbo.json",
  before: string,
  after: string,
): boolean {
  const field = path === "turbo.json" ? "tasks" : "scripts";
  try {
    const prev = registrations(before, field);
    const next = registrations(after, field);
    if (prev === null || next === null || prev.rest !== next.rest) return false;
    return (
      !isDeepStrictEqual(prev.gates, next.gates) &&
      [...prev.gates.keys()].every((key) => next.gates.has(key))
    );
  } catch {
    return false;
  }
}
