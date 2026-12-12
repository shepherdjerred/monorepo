import { readFileSync } from "node:fs";

const provider = process.argv[2];
if (!["claude", "agy", "grok"].includes(provider)) {
  throw new Error(`Unsupported status line provider: ${provider}`);
}

const input = JSON.parse(readFileSync(0, "utf8"));
const rawModel = input.model?.display_name || input.model?.id || "Model —";
// Antigravity sometimes reports the effort only in the model label.
const labelEffort = / \((none|low|medium|high|xhigh|max)\)$/i.exec(
  rawModel,
)?.[1];
const effort =
  provider === "agy"
    ? input.model?.effort || labelEffort?.toLowerCase()
    : input.effort?.level;
const suffix = ` (${effort})`;
const model =
  provider === "agy" && effort && rawModel.toLowerCase().endsWith(suffix)
    ? rawModel.slice(0, -suffix.length)
    : rawModel;
const parts = [model];
if (effort) parts.push(`effort ${effort}`);

const cost =
  provider === "agy" ? input.cost?.total_usd : input.cost?.total_cost_usd;
if (Number.isFinite(cost) && cost > 0) {
  parts.push(cost < 0.01 ? "est. <$0.01" : `est. $${cost.toFixed(2)}`);
}

const used = input.context_window?.used_percentage;
if (Number.isFinite(used) && used >= 0 && used <= 100) {
  parts.push(`ctx ${Math.round(used)}% used`);
}

console.log(parts.join(" · "));
