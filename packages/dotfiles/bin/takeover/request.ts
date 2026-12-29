// Shared types, request/prepared parsing, and terminal/path helpers for Herdr takeovers.
import type { SessionArtifacts } from "./artifacts.ts";

export type Launcher = "wrapper" | "profile" | "auto";
export type PreparedSummary = {
  readonly title: string;
  readonly cwd: string;
  readonly handoffPath: string;
  readonly prompt: string;
  readonly artifacts?: SessionArtifacts | null;
};
export type Request = {
  readonly terminal: string;
  readonly space: string;
  readonly tab: string;
  readonly tabIndex: number;
  readonly tabName: string | null;
  readonly pane: string;
  readonly splitTab: boolean;
  readonly cwd: string;
  readonly provider: string;
  readonly machine: string | null;
  readonly targetMachine: string | null;
  readonly spaceTabCount: number;
  readonly spaceName: string | null;
  readonly targetRepoCandidates: readonly string[];
  readonly agentArgs: readonly string[];
  readonly agentEnv?: Readonly<Record<string, string>>;
  readonly safe: boolean;
  readonly launcher: Launcher;
  readonly focus?: boolean;
  readonly sessionTitle?: string | null;
  readonly sourceProvider?: string | null;
  readonly sourceStatus?: string | null;
  readonly waitForConfirmation?: boolean;
  readonly sourceArgv?: readonly string[];
  readonly note: string | null;
  readonly prepared: PreparedSummary | null;
};
export type ExecResult = {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};
export type MachineEnv = { readonly home: string; readonly windows: boolean };
export type SpaceInfo = {
  readonly id: string;
  readonly name: string;
  readonly folder: string | null;
  readonly machine: string | null;
};
export type NewTabResult = {
  readonly tab: string | null;
  readonly terminal: string;
};
export type NewSpaceResult = NewTabResult & { readonly space: string | null };
export type WorktreeEntry = {
  readonly path: string;
  readonly head: string;
  readonly branch: string | null;
};

export type Runtime = {
  readonly git: (
    m: string | null,
    cwd: string,
    args: string[],
  ) => Promise<ExecResult>;
  readonly machineEnv: (machine: string | null) => Promise<MachineEnv>;
  readonly dirExists: (
    m: string | null,
    dir: string,
    windows: boolean,
  ) => Promise<boolean>;
  readonly readHandoff: (
    m: string | null,
    path: string,
    windows: boolean,
  ) => Promise<string>;
  readonly writeTargetHandoff: (
    m: string | null,
    env: MachineEnv,
    fileName: string,
    markdown: string,
  ) => Promise<string>;
  readonly writeFallbackHandoff?: (
    m: string | null,
    terminal: string,
    md: string,
  ) => Promise<string | null>;
  readonly findSessionArtifacts?: (
    m: string | null,
    terminal: string,
    cwd: string,
    sourceArgv?: readonly string[],
  ) => Promise<SessionArtifacts | null>;
  readonly listSpaces: () => Promise<readonly SpaceInfo[]>;
  readonly newSpace: (args: Record<string, unknown>) => Promise<NewSpaceResult>;
  readonly selectSpace: (args: Record<string, unknown>) => Promise<void>;
  readonly closeSpace: (args: Record<string, unknown>) => Promise<void>;
  readonly newTab: (args: Record<string, unknown>) => Promise<NewTabResult>;
  readonly moveTab: (args: Record<string, unknown>) => Promise<void>;
  readonly closeTab: (args: Record<string, unknown>) => Promise<void>;
  readonly splitPane: (args: Record<string, unknown>) => Promise<string>;
  readonly closePane: (args: Record<string, unknown>) => Promise<void>;
  readonly hc: (args: string[]) => Promise<ExecResult>;
};

export type Step =
  | "preflight"
  | "preparing"
  | "syncing"
  | "opening"
  | "moving"
  | "closing";
export type Progress = {
  readonly step: Step;
  readonly title: string | null;
  readonly handoffPath: string | null;
};
export type Outcome = {
  readonly title: string;
  readonly cwd: string;
  readonly handoffPath: string;
  readonly terminal: string;
  readonly tab: string | null;
  readonly space: string | null;
  readonly targetMachine: string | null;
  readonly migrated: boolean;
  readonly splitTab: boolean;
  readonly messageSent: "argument";
};

const badType = (msg: string): never => {
  throw new TypeError(msg);
};
export const fields = (v: unknown, what: string): Map<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? new Map<string, unknown>(Object.entries(v))
    : badType(`${what} must be a JSON object.`);
const text = (v: unknown, f: string): string =>
  typeof v === "string" && v.trim().length > 0
    ? v
    : badType(`Request ${f} must be a non-empty string.`);
const nullableText = (v: unknown, f: string): string | null =>
  v === null || v === undefined ? null : text(v, f);
const positiveInt = (v: unknown, f: string): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1
    ? v
    : badType(`Request ${f} must be a positive integer.`);
const boolField = (v: unknown, f: string): boolean =>
  typeof v === "boolean" ? v : badType(`Request ${f} must be a boolean.`);
const strings = (v: unknown, f: string): string[] =>
  Array.isArray(v)
    ? v.map((x: unknown) =>
        typeof x === "string"
          ? x
          : badType(`Request ${f} must be a string array.`),
      )
    : badType(`Request ${f} must be a string array.`);

function parsePrepared(value: unknown): PreparedSummary | null {
  if (value === null || value === undefined) return null;
  const p = fields(value, "Request prepared");
  const hp = p.get("handoffPath");
  if (typeof hp !== "string")
    throw new TypeError("Request prepared.handoffPath must be a string.");
  return {
    title: text(p.get("title"), "prepared.title").trim(),
    cwd: text(p.get("cwd"), "prepared.cwd"),
    handoffPath: hp,
    prompt: text(p.get("prompt"), "prepared.prompt"),
  };
}

function optionalEnvMap(
  v: unknown,
  f: string,
): Record<string, string> | undefined {
  if (v === undefined || v === null) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of fields(v, `Request ${f}`)) {
    if (typeof val !== "string" || val.length === 0 || k.trim() === "")
      throw new TypeError(
        `Request ${f} must map non-empty keys to non-empty strings.`,
      );
    out[k] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseOptionalMeta(r: Map<string, unknown>) {
  const rawFocus = r.get("focus");
  const rawWait = r.get("waitForConfirmation");
  const focus =
    rawFocus === undefined ? undefined : boolField(rawFocus, "focus");
  const waitForConfirmation =
    rawWait === undefined
      ? undefined
      : boolField(rawWait, "waitForConfirmation");
  const sessionTitle = r.has("sessionTitle")
    ? nullableText(r.get("sessionTitle"), "sessionTitle")
    : undefined;
  const sourceProvider = r.has("sourceProvider")
    ? nullableText(r.get("sourceProvider"), "sourceProvider")
    : undefined;
  const sourceStatus = r.has("sourceStatus")
    ? nullableText(r.get("sourceStatus"), "sourceStatus")
    : undefined;
  const sourceArgv =
    r.has("sourceArgv") && r.get("sourceArgv") !== undefined
      ? strings(r.get("sourceArgv"), "sourceArgv")
      : undefined;
  return {
    ...(focus === undefined ? {} : { focus }),
    ...(waitForConfirmation === undefined ? {} : { waitForConfirmation }),
    ...(sessionTitle === undefined ? {} : { sessionTitle }),
    ...(sourceProvider === undefined ? {} : { sourceProvider }),
    ...(sourceStatus === undefined ? {} : { sourceStatus }),
    ...(sourceArgv === undefined ? {} : { sourceArgv }),
  };
}

export function parseRequestValue(value: unknown): Request {
  const r = fields(value, "Request");
  const launcher = r.get("launcher");
  if (launcher !== "wrapper" && launcher !== "profile" && launcher !== "auto")
    throw new TypeError(
      `Request launcher must be "wrapper", "profile", or "auto", got ${JSON.stringify(launcher)}.`,
    );
  const rawNote = nullableText(r.get("note"), "note");
  const machine = nullableText(r.get("machine"), "machine");
  const rawCount = r.get("spaceTabCount");
  const rawCands = r.get("targetRepoCandidates");
  const agentEnv = optionalEnvMap(r.get("agentEnv"), "agentEnv");
  return {
    terminal: text(r.get("terminal"), "terminal"),
    space: text(r.get("space"), "space"),
    tab: text(r.get("tab"), "tab"),
    tabIndex: positiveInt(r.get("tabIndex"), "tabIndex"),
    tabName: nullableText(r.get("tabName"), "tabName"),
    pane: text(r.get("pane"), "pane"),
    splitTab: boolField(r.get("splitTab"), "splitTab"),
    cwd: text(r.get("cwd"), "cwd"),
    provider: text(r.get("provider"), "provider"),
    machine,
    targetMachine: r.has("targetMachine")
      ? nullableText(r.get("targetMachine"), "targetMachine")
      : machine,
    spaceTabCount:
      rawCount === undefined ? 2 : positiveInt(rawCount, "spaceTabCount"),
    spaceName: r.has("spaceName")
      ? nullableText(r.get("spaceName"), "spaceName")
      : null,
    targetRepoCandidates:
      rawCands === undefined ? [] : strings(rawCands, "targetRepoCandidates"),
    agentArgs: strings(r.get("agentArgs"), "agentArgs"),
    ...(agentEnv === undefined ? {} : { agentEnv }),
    safe: boolField(r.get("safe"), "safe"),
    launcher,
    ...parseOptionalMeta(r),
    note: rawNote === null ? null : rawNote.trim(),
    prepared: parsePrepared(r.get("prepared")),
  };
}

export function parseRequest(json: string): Request {
  return parseRequestValue(JSON.parse(json));
}

export function parsePreparedTakeover(
  stdout: string,
  fallbackCwd: string,
): PreparedSummary {
  const obj = fields(JSON.parse(stdout), "PreparedTakeover");
  const prompt = obj.get("prompt");
  if (typeof prompt !== "string" || prompt.trim().length === 0)
    throw new TypeError("takeover returned an empty prompt.");
  const rawTitle = obj.get("title");
  const rawCwd = obj.get("cwd");
  const rawHandoff = obj.get("handoffPath");
  const title =
    typeof rawTitle === "string" && rawTitle.trim().length > 0
      ? rawTitle.trim()
      : "Session takeover";
  return {
    title,
    cwd:
      typeof rawCwd === "string" && rawCwd.trim().length > 0
        ? rawCwd
        : fallbackCwd,
    handoffPath: typeof rawHandoff === "string" ? rawHandoff : "",
    prompt,
  };
}

export const isCrossMachine = (request: Request): boolean =>
  request.targetMachine !== request.machine;

export function bareTerminal(terminal: string, machine: string | null): string {
  if (machine !== null && terminal.startsWith(`${machine}/`))
    return terminal.slice(machine.length + 1);
  const slash = terminal.indexOf("/");
  return machine !== null && slash > 0 ? terminal.slice(slash + 1) : terminal;
}

export const qualifiedTerminal = (
  terminal: string,
  machine: string | null,
): string =>
  machine === null || terminal.includes("/")
    ? terminal
    : `${machine}/${terminal}`;

export function shortTitle(title: string): string {
  const line =
    title
      .split("\n")
      .map((p) => p.replaceAll(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  if (line === "") return "Takeover";
  return line.length <= 48 ? line : `${line.slice(0, 47).trimEnd()}…`;
}

export function normPath(value: string): string {
  const fwd = value.replaceAll("\\", "/");
  const stripped = fwd.replace(/\/+$/u, "");
  return stripped === "" && fwd.startsWith("/") ? "/" : stripped;
}

export const samePath = (a: string, b: string, win: boolean): boolean =>
  win
    ? normPath(a).toLowerCase() === normPath(b).toLowerCase()
    : normPath(a) === normPath(b);

export const lastSeg = (p: string, fallback: string): string =>
  p.split("/").findLast((s) => s.length > 0) ?? fallback;
