import type { BrokerRequest } from "@shepherdjerred/iris-protocol/approvals";
import { sendBrokerRequest } from "#src/cli/broker-client.ts";

const MAX_ASK_STEPS = 25;
const DEFAULT_ASK_STEPS = 10;

export const IRIS_ASK_USAGE = [
  "Usage: iris-ask <prompt> [--model <id>] [--max-steps <1..25>] [--out-file <rel-path>] [--label <title>] [--no-web] [--json]",
  "",
  "Run a bounded headless Iris sub-agent inside the sandbox (max depth 2).",
  "",
  "Options:",
  "  --model <id>            Override the default fast model",
  "  --max-steps <1..25>     Maximum tool steps (default: 10)",
  "  --out-file <rel-path>   Write full output inside $IRIS_SCRATCH/<rel-path> and return a compact preview",
  "  --label <title>         Short human label shown in Iris Research Workbench",
  "  --no-web                Disable native provider web search tools (enabled by default)",
  "  --json                  Emit raw JSON broker response",
  "  -h, --help              Show this help message and exit",
].join("\n");

export type ParsedAskArgs = {
  readonly help: boolean;
  readonly prompt: string;
  readonly modelId?: string;
  readonly maxSteps: number;
  readonly outFile?: string;
  readonly label?: string;
  readonly webSearch: boolean;
  readonly json: boolean;
};

type AskMutableState = {
  help: boolean;
  modelId: string | undefined;
  maxSteps: number;
  outFile: string | undefined;
  label: string | undefined;
  webSearch: boolean;
  json: boolean;
};

function parseValidMaxSteps(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw ?? String(fallback));
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_ASK_STEPS
    ? parsed
    : fallback;
}

function applyValueFlag(
  state: AskMutableState,
  flag: string,
  value: string | undefined,
): boolean {
  if (flag === "--model") {
    if (value !== undefined && value !== "") state.modelId = value;
    return true;
  }
  if (flag === "--max-steps") {
    state.maxSteps = parseValidMaxSteps(value, state.maxSteps);
    return true;
  }
  if (flag === "--out-file") {
    if (value !== undefined && value !== "") state.outFile = value;
    return true;
  }
  if (flag === "--label") {
    const trimmed = value?.trim();
    if (trimmed !== undefined && trimmed !== "") {
      state.label = trimmed.slice(0, 120);
    }
    return true;
  }
  return false;
}

function applyBooleanFlag(state: AskMutableState, flag: string): boolean {
  if (flag === "-h" || flag === "--help") {
    state.help = true;
    return true;
  }
  if (flag === "--json") {
    state.json = true;
    return true;
  }
  if (flag === "--no-web") {
    state.webSearch = false;
    return true;
  }
  return false;
}

export function parseAskArgs(argv: readonly string[]): ParsedAskArgs {
  const state: AskMutableState = {
    help: false,
    modelId: undefined,
    maxSteps: DEFAULT_ASK_STEPS,
    outFile: undefined,
    label: undefined,
    webSearch: true,
    json: false,
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (applyBooleanFlag(state, arg)) continue;
    if (applyValueFlag(state, arg, argv[i + 1])) {
      i += 1;
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (
      eqIdx > 0 &&
      applyValueFlag(state, arg.slice(0, eqIdx), arg.slice(eqIdx + 1))
    ) {
      continue;
    }
    positional.push(arg);
  }

  return {
    help: state.help,
    prompt: positional.join(" ").trim(),
    ...(state.modelId === undefined ? {} : { modelId: state.modelId }),
    maxSteps: state.maxSteps,
    ...(state.outFile === undefined ? {} : { outFile: state.outFile }),
    ...(state.label === undefined ? {} : { label: state.label }),
    webSearch: state.webSearch,
    json: state.json,
  };
}

export function buildDelegateAskRequest(input: {
  readonly args: ParsedAskArgs;
  readonly sessionId: string;
  readonly toolCallId?: string | undefined;
  readonly depth: number;
  readonly idempotencyKey?: string;
}): Extract<BrokerRequest, { action: "delegate_ask" }> {
  return {
    action: "delegate_ask",
    sessionId: input.sessionId,
    ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
    idempotencyKey:
      input.idempotencyKey ?? `ask-${crypto.randomUUID().slice(0, 10)}`,
    prompt: input.args.prompt,
    ...(input.args.modelId === undefined
      ? {}
      : { modelId: input.args.modelId }),
    maxSteps: input.args.maxSteps,
    depth: input.depth,
    ...(input.args.outFile === undefined
      ? {}
      : { outFile: input.args.outFile }),
    ...(input.args.label === undefined ? {} : { label: input.args.label }),
    webSearch: input.args.webSearch,
  };
}

function writeAskOutcome(
  response: Awaited<ReturnType<typeof sendBrokerRequest>>,
  json: boolean,
): never {
  if (json) {
    process.stdout.write(`${JSON.stringify(response)}\n`);
    process.exit(response.ok ? 0 : 1);
  }
  if (response.stdout !== undefined && response.stdout !== "") {
    const text = response.stdout.endsWith("\n")
      ? response.stdout
      : `${response.stdout}\n`;
    process.stdout.write(text);
  }
  if (!response.ok && response.error !== undefined) {
    process.stderr.write(`${response.error}\n`);
  }
  process.exit(response.ok ? 0 : 1);
}

async function main(): Promise<void> {
  const args = parseAskArgs(Bun.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${IRIS_ASK_USAGE}\n`);
    process.exit(0);
  }
  if (args.prompt === "") {
    process.stderr.write(`${IRIS_ASK_USAGE}\n`);
    process.exit(2);
  }

  const rawDepth = Number(Bun.env["IRIS_DELEGATE_DEPTH"] ?? "0");
  const depth = Number.isInteger(rawDepth) && rawDepth >= 0 ? rawDepth : 0;

  const response = await sendBrokerRequest(
    buildDelegateAskRequest({
      args,
      sessionId: Bun.env["IRIS_SESSION_ID"] ?? "home",
      toolCallId: Bun.env["IRIS_TOOL_CALL_ID"],
      depth,
    }),
  );

  writeAskOutcome(response, args.json);
}

if (import.meta.main) {
  await main();
}
