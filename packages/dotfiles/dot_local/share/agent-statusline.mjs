import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROVIDERS = {
  claude: "claude-code",
  agy: "antigravity",
  grok: "grok",
  kimi: "kimi",
};
const LIMITS = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  spend_limit: "Spend limit",
};

const provider = process.argv[2];
if (!Object.hasOwn(PROVIDERS, provider)) {
  throw new Error(`Unsupported status line provider: ${provider}`);
}

const input = JSON.parse(readFileSync(0, "utf8"));
function displayText(value) {
  return typeof value === "string" &&
    value.length <= 200 &&
    !/[\p{Cc}]/u.test(value)
    ? value.trim() || undefined
    : undefined;
}

function percentage(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function accountLimits(rateLimits) {
  return Object.entries(LIMITS).flatMap(([id, label]) => {
    const limit = rateLimits?.[id];
    const resetsAt =
      typeof limit?.resets_at === "number"
        ? limit.resets_at * 1_000
        : undefined;
    const usedPercent = limit?.used_percentage;
    const hasReset = Number.isSafeInteger(resetsAt) && resetsAt > 0;
    if (!hasReset && !percentage(usedPercent)) return [];
    return [
      {
        id,
        label,
        ...(percentage(usedPercent) ? { usedPercent } : {}),
        ...(hasReset ? { resetsAt } : {}),
      },
    ];
  });
}

function publish(session) {
  const terminal = process.env.HC_TERMINAL_ID;
  const launchId = process.env.AGENT_LAUNCH_ID;
  if (
    !/^t[\da-z]+$/u.test(terminal ?? "") ||
    !launchId ||
    process.env.HERDR_AGENT_USAGE_PROVIDER !== session.provider
  )
    return;
  const dir = join(homedir(), ".local", "state", "agent-reporter", "usage");
  const file = join(dir, `${terminal}.json`);
  const temp = join(dir, `${terminal}.${randomUUID()}.tmp`);
  const contents = JSON.stringify({ launchId, session });
  try {
    try {
      if (readFileSync(file, "utf8") === contents) return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, contents, { flag: "wx", mode: 0o600 });
    try {
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  } catch {
    // Herdr usage is optional. A filesystem failure must leave the native footer usable.
  }
}

if (provider === "kimi") {
  const sessionId = displayText(input.sessionId);
  const model = displayText(input.model);
  const used =
    typeof input.contextUsage === "number" && input.maxContextTokens > 0
      ? input.contextUsage * 100
      : undefined;
  if (sessionId) {
    publish({
      provider,
      sessionId,
      ...(model ? { model, modelSource: "live" } : {}),
      ...(percentage(used) ? { contextUsedPercent: used } : {}),
    });
  }
  // An empty response tells Kimi to keep its native status line.
  process.exit(0);
}

const rawModel =
  displayText(input.model?.display_name) ?? displayText(input.model?.id);
// Antigravity sometimes reports the effort only in the model label.
const labelEffort = / \((none|low|medium|high|xhigh|max)\)$/i.exec(
  rawModel ?? "",
)?.[1];
const effort =
  provider === "agy"
    ? (displayText(input.model?.effort) ?? labelEffort?.toLowerCase())
    : displayText(input.effort?.level);
const suffix = ` (${effort})`;
const model =
  provider === "agy" && effort && rawModel?.toLowerCase().endsWith(suffix)
    ? rawModel.slice(0, -suffix.length)
    : rawModel;
const parts = [model ?? "Model —"];
if (effort) parts.push(`effort ${effort}`);

const cost =
  provider === "agy" ? input.cost?.total_usd : input.cost?.total_cost_usd;
if (Number.isFinite(cost) && cost > 0) {
  parts.push(cost < 0.01 ? "est. <$0.01" : `est. $${cost.toFixed(2)}`);
}

const used = input.context_window?.used_percentage;
if (percentage(used)) {
  parts.push(`ctx ${Math.round(used)}% used`);
}

console.log(parts.join(" · "));

const sessionId = displayText(input.session_id);
const limits = accountLimits(input.rate_limits);
const source =
  provider === "grok" && process.env.HERDR_AGENT_USAGE_PROVIDER === "cursor"
    ? "cursor"
    : PROVIDERS[provider];
publish({
  provider: source,
  ...(sessionId ? { sessionId } : {}),
  ...(model ? { model, modelSource: "live" } : {}),
  ...(effort ? { effort, effortSource: "live" } : {}),
  ...(Number.isFinite(cost) && cost >= 0
    ? {
        costUsd: cost,
        costKind: "provider-estimate",
        costScope: provider === "grok" ? "process" : "session",
      }
    : {}),
  ...(percentage(used) ? { contextUsedPercent: used } : {}),
  ...(limits.length > 0 ? { limits } : {}),
});
