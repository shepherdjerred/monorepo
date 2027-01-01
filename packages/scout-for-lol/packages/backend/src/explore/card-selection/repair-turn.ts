import type { coachRunSettings } from "#src/coach/execution-profile.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import {
  ExploreCardSelectionSchema,
  repairExploreCardSelection,
  type ExploreCardSelection,
} from "#src/explore/card-selection/repair.ts";
import { withExploreSpend } from "#src/explore/spending/model.ts";
import { assertWithinBudget } from "#src/lib/llm-budget.ts";
import type { getLlmRuntime } from "#src/lib/llm-runtime.ts";
import { generateText, Output } from "ai";

type ActiveLlmRuntime = NonNullable<ReturnType<typeof getLlmRuntime>>;

export async function repairTurnCardSelection(input: {
  params: ExploreAgentParams;
  runtime: ActiveLlmRuntime;
  model: string;
  settings: Omit<ReturnType<typeof coachRunSettings>, "model">;
  selection: ExploreCardSelection;
  eligibleMatchIds: Set<string>;
  eligibleLoadoutPairs: Set<string>;
  stepsUsed: number;
  outputTokensUsed: number;
  recordUsage: (tokens: {
    inputTokens: number | undefined;
    outputTokens: number | undefined;
  }) => void;
}): Promise<ExploreCardSelection> {
  const {
    params,
    runtime,
    model,
    settings,
    eligibleMatchIds,
    eligibleLoadoutPairs,
  } = input;
  return await repairExploreCardSelection({
    selection: input.selection,
    eligibleMatchIds,
    eligibleLoadoutPairs,
    stepsUsed: input.stepsUsed,
    outputTokensUsed: input.outputTokensUsed,
    limits: settings,
    abortSignal: params.abortSignal,
    correct: async ({ selection, failure, maxOutputTokens, abortSignal }) => {
      assertWithinBudget();
      await params.emit({
        type: "activity",
        text: "Checking card selections…",
        toolCallId: null,
        ignorable: true,
      });
      const correction = await generateText({
        model: withExploreSpend(runtime.languageModel(model), {
          ownerId: params.ownerId,
          runId: params.runId,
          pool: params.pool,
          model,
          reasoningEffort: settings.reasoningEffort,
        }),
        output: Output.object({ schema: ExploreCardSelectionSchema }),
        maxOutputTokens,
        maxRetries: 0,
        ...(abortSignal === undefined ? {} : { abortSignal }),
        prompt: JSON.stringify({
          instruction:
            "Correct only the requested cards using the latest query's eligible choices. Keep valid requests. Never invent an id or reuse an earlier query. If no eligible choice supports a requested card, explicitly return no such card. No tools are available.",
          failure: failure.message,
          selection,
          eligibleMatchIds: [...eligibleMatchIds],
          eligibleLoadoutPairs: [...eligibleLoadoutPairs],
        }),
        ...runtime.callOptions({
          workload: "scout.explore",
          model,
          sessionId: params.runId,
        }),
      });
      input.recordUsage(correction.usage);
      return ExploreCardSelectionSchema.parse(correction.output);
    },
  });
}
