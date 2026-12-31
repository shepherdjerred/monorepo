import { describe, expect, it } from "vitest";
import { describeRunFailure } from "#src/brain/run-failure.ts";

describe("describeRunFailure", () => {
  it.each([
    [
      "Failed after 3 attempts. Last error: AI_APICallError: budget exceeded: monthly budget hard limit ($200.0000) reached for provider 'openai' (spent $210.0000)",
      "The monthly OpenAI budget is used up. Switch to another provider's model, or raise the limit.",
    ],
    [
      "Your prepayment credits are depleted. Please go to AI Studio.",
      "Google Gemini is out of prepaid credits. Add credits, or switch to another provider's model.",
    ],
    [
      "Project `proj_example` does not have access to model `example-model`",
      "This account can't use example-model. Choose another model.",
    ],
    ["Something else broke", "Something else broke"],
  ])("explains %s", (message, expected) => {
    expect(describeRunFailure(new Error(message), "gemini-test")).toBe(
      expected,
    );
  });
});
