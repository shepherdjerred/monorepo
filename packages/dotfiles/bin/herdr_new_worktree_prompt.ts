import type { WorktreeChoice } from "./herdr-worker-cli-args.ts";
import { measureStage, type StageMs } from "./herdr_worktree/timing.ts";
import {
  fields,
  firstErrorLine,
  type CapturedProcess,
} from "./herdr_worker_cli.ts";

/** The part of a new-worktree request that decides how its first message is sent. */
export type FirstMessage = {
  readonly provider: string | null;
  readonly choice?: WorktreeChoice;
  readonly message: string;
  /** False when the message only names the branch and space. */
  readonly sendMessage: boolean;
};

/** What reaching the new terminal needs from the caller. */
export type TerminalAccess = {
  readonly stageMs?: StageMs;
  readonly hc: (args: string[]) => Promise<CapturedProcess>;
  readonly sleep: (ms: number) => Promise<void>;
};

export function codexPlan(
  request: Pick<FirstMessage, "provider" | "choice">,
): boolean {
  return request.provider === "codex" && request.choice?.mode === "plan";
}

function agentState(result: CapturedProcess, plan: boolean): string | null {
  if (result.code !== 0) return null;
  const terminal = fields(JSON.parse(result.stdout), "hc get");
  const status = terminal.get("status");
  if (status === null || status === undefined) return null;
  const agent = fields(status, "hc status");
  if (plan) {
    if (terminal.get("state") !== "live" || agent.get("app") !== "codex")
      return null;
    if (terminal.get("turn") !== 0)
      throw new Error(
        "Codex already started a turn. The Plan prompt was not sent.",
      );
  }
  const state = agent.get("state");
  return typeof state === "string" ? state : null;
}

function codexMode(screen: CapturedProcess): "plan" | "default" | null {
  if (screen.code !== 0) return null;
  const footer = screen.stdout.trimEnd().split("\n").at(-1) ?? "";
  if (/(?:^|\s)Plan mode(?: \([^)]+\))?\s*(?:·|$)/.test(footer)) return "plan";
  // The wrapper can already be idle while the first frame is still loading.
  return /for shortcuts|Vim: Insert/.test(footer) ||
    /^\s*›/m.test(screen.stdout)
    ? "default"
    : null;
}

/** Only confirm our own unchanged draft, never text in the transcript or a
 * clipped paste. The composer sits above the status line and mode footer. */
function hasPlanDraft(screen: CapturedProcess, message: string): boolean {
  if (codexMode(screen) !== "plan") return false;
  const lines = screen.stdout.trimEnd().split(/\r?\n/);
  const start = lines.findLastIndex((line) => line.startsWith("› "));
  if (start === -1 || lines.at(-3) !== "") return false;
  if (
    lines
      .slice(start + 1, -3)
      .some((line) => line !== "" && !line.startsWith("  "))
  )
    return false;
  const draft = lines
    .slice(start, -3)
    .map((line) => line.slice(2))
    .join("\n");
  return draft.trimEnd() === message.replaceAll("\r\n", "\n");
}

function planSendState(result: CapturedProcess): "sent" | "idle" | null {
  if (result.code !== 0) return null;
  const terminal = fields(JSON.parse(result.stdout), "hc get");
  if (terminal.get("turn") === 1) return "sent";
  // hc advances the turn counter when work finishes.
  const state = agentState(result, true);
  if (state === "working") return "sent";
  return state === "idle" ? "idle" : null;
}

async function switchToPlan(
  hc: (args: string[]) => Promise<CapturedProcess>,
  terminal: string,
): Promise<void> {
  const keys = await hc(["keys", terminal, "shift+tab"]);
  if (keys.code !== 0)
    throw new Error(
      `Could not select Codex Plan mode: ${firstErrorLine(keys.stderr || keys.stdout, "hc keys failed")}`,
    );
}

/** A startup prompt bypasses Codex's slash commands. Switch only a fresh,
 * idle session and confirm the mode in the footer before revealing the task. */
async function waitForAgent(
  runtime: TerminalAccess,
  terminal: string,
  plan: boolean,
): Promise<void> {
  let switched = false;
  let state: string | null = null;
  for (let i = 0; i < 120; i++) {
    if (i > 0) await runtime.sleep(500);
    state = agentState(await runtime.hc(["get", terminal, "--json"]), plan);
    if (state !== "idle") continue;
    if (!plan) return;
    state = "waiting for Plan mode";
    const mode = codexMode(
      await runtime.hc(["read", terminal, "--lines", "0"]),
    );
    if (mode === "plan") return;
    if (mode === null || switched) continue;
    await switchToPlan(runtime.hc, terminal);
    switched = true;
  }
  throw new Error(
    `The space is ready, but ${plan ? "Codex Plan mode was not confirmed" : "the agent never became idle"} (last: ${state ?? "unknown"}); its first message wasn't sent.`,
  );
}

// On Windows, hc can paste a multiline message without submitting it.
// Never paste twice. Only press Enter on the original Plan draft at turn 0.
async function confirmPlanPrompt(
  runtime: TerminalAccess,
  terminal: string,
  message: string,
): Promise<void> {
  const screen = await runtime.hc(["read", terminal, "--lines", "0"]);
  const state = planSendState(await runtime.hc(["get", terminal, "--json"]));
  if (state === "sent") return;
  if (state === "idle" && hasPlanDraft(screen, message)) {
    const enter = await runtime.hc(["keys", terminal, "enter"]);
    if (enter.code !== 0)
      throw new Error(
        firstErrorLine(enter.stderr || enter.stdout, "hc keys failed"),
      );
    for (let i = 0; i < 10; i++) {
      await runtime.sleep(500);
      const result = await runtime.hc(["get", terminal, "--json"]);
      if (planSendState(result) === "sent") return;
    }
  }
  throw new Error(
    "Codex is in Plan mode, but Herdr could not confirm the first message. Check the space before retrying.",
  );
}

export async function prepareFirstMessage(
  runtime: TerminalAccess,
  terminal: string,
  request: FirstMessage,
): Promise<void> {
  const plan = codexPlan(request);
  const stages = runtime.stageMs ?? {};
  await measureStage(stages, "promptReady", () =>
    waitForAgent(runtime, terminal, plan),
  );
  if (!request.sendMessage) return;
  await measureStage(stages, "firstMessage", () =>
    sendFirstMessage(runtime, terminal, request.message, plan),
  );
}

async function sendFirstMessage(
  runtime: TerminalAccess,
  terminal: string,
  message: string,
  plan: boolean,
): Promise<void> {
  const sent = await runtime.hc([
    "send",
    terminal,
    ...(plan ? ["--json", "--if", "idle", "--"] : []),
    message,
  ]);
  if (sent.code !== 0)
    throw new Error(
      `The space is ready, but its first message wasn't sent: ${firstErrorLine(sent.stderr || sent.stdout, "hc send failed")}`,
    );
  if (
    plan &&
    fields(JSON.parse(sent.stdout), "hc send").get("started") !== true
  )
    await confirmPlanPrompt(runtime, terminal, message);
}
