import { gatewayBudgetExceededFrom } from "@shepherdjerred/llm-runtime";

const CREDITS_DEPLETED =
  /credits are depleted|credit balance is too low|insufficient_quota/iu;
const NO_MODEL_ACCESS = /does not have access to model `(?<model>[^`]+)`/u;

const PROVIDER_NAMES: ReadonlyMap<string, string> = new Map([
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["google", "Google Gemini"],
]);

function providerForModel(modelId: string): string {
  if (modelId.includes("gemini")) return "Google Gemini";
  if (modelId.includes("claude")) return "Anthropic";
  return "OpenAI";
}

/** Turn an account or budget failure into a short message a person can act on. */
export function describeRunFailure(error: unknown, modelId: string): string {
  const budget = gatewayBudgetExceededFrom(error);
  if (budget !== undefined) {
    const owner = /^provider '(?<provider>[^']+)'$/u.exec(budget.owner ?? "")
      ?.groups?.["provider"];
    const name = owner === undefined ? undefined : PROVIDER_NAMES.get(owner);
    const period = budget.period === undefined ? "" : `${budget.period} `;
    return `The ${period}${name ?? owner ?? "AI"} budget is used up. Switch to another provider's model, or raise the limit.`;
  }
  if (!(error instanceof Error)) return "Assistant turn failed";
  if (CREDITS_DEPLETED.test(error.message)) {
    return `${providerForModel(modelId)} is out of prepaid credits. Add credits, or switch to another provider's model.`;
  }
  const model = NO_MODEL_ACCESS.exec(error.message)?.groups?.["model"];
  if (model !== undefined) {
    return `This account can't use ${model}. Choose another model.`;
  }
  return error.message;
}
