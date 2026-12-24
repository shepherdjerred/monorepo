import { EXPLORE_JUDGE_MODEL } from "#src/explore/replay/judge.ts";
import { gatewayCredentialsFromEnv } from "@shepherdjerred/llm-runtime/credentials";
import { requireCredentialsFor } from "@shepherdjerred/llm-runtime";
import type { ScenarioCliOptions } from "./scenario-args.ts";

/** The run's model credentials, checked before any scenario world is built. */
export function requireScenarioCredentials(
  options: Pick<ScenarioCliOptions, "judge" | "model">,
) {
  const credentials = gatewayCredentialsFromEnv(Bun.env, {
    caller: "scout-explore-scenario-evals",
  });
  if (options.judge) requireCredentialsFor(EXPLORE_JUDGE_MODEL, credentials);
  requireCredentialsFor(options.model, credentials);
  return credentials;
}
