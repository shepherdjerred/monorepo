import { parseArgs } from "node:util";
import { z } from "zod";
import {
  loadGlitterContextFromS3,
  resolveGlitterContextS3ConfigFromEnv,
} from "../../../../packages/glitter-context/src/index.ts";
import type { StylePromptContext } from "../../../../packages/glitter-context/src/schema.ts";
import {
  generateValidatedObject,
  requireCredentialsFor,
} from "../../../../packages/llm-runtime/src/index.ts";
import {
  BRIDGE_MODEL_ID,
  createGlitterLlmRuntime,
  getBridgeModel,
} from "./chat-bridge.ts";
import { dedupePhrases } from "./sanitize.ts";
import { SituationCategorySchema, type SituationCategory } from "./schema.ts";

const PhraseExpansionResponseSchema = z.object({
  phrases: z.array(z.string().min(1)).min(1),
});

function formatSummary(summary: StylePromptContext["summary"]): string {
  return typeof summary === "string" ? summary : summary.join(" ");
}

function buildExpansionPrompt(
  personId: string,
  category: SituationCategory,
  count: number,
  styleContext: StylePromptContext,
): { instructions: string; input: string } {
  const instructions = [
    `You are writing authentic in-game Modern Warfare 2 (IW4x) lobby chat lines for ${styleContext.author} (${personId}).`,
    "Hard rules:",
    `- Generate ${String(count)} distinct phrases.`,
    "- Each line must be concise (<= 14 words), plain printable ASCII only (no emojis, no smart quotes).",
    "- Optional placeholders: {target} for another player's name, {streak} for a streak number.",
    "- Never include pipe '|' characters.",
    "- This is a private close-friends 2009 MW2 lobby: authentic cursing, vulgar trash talk, and over-the-top roasts matching the persona's voice are encouraged (do NOT sanitize into polite HR speak).",
    `Summary: ${formatSummary(styleContext.summary)}`,
    `Voice: ${styleContext.voice.join("; ")}`,
    `Style markers: ${styleContext.style_markers.join("; ")}`,
    `Humor/tone: ${styleContext.humor_or_tone.join("; ")}`,
    `How to mimic: ${styleContext.how_to_mimic.join("; ")}`,
    `Sample messages: ${styleContext.sample_messages.slice(0, 12).join(" / ")}`,
  ].join("\n");

  const input = `Generate ${String(count)} distinct, fresh IW4x chat lines for situation category "${category}".`;
  return { instructions, input };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      person: { type: "string" },
      category: { type: "string", default: "kill_generic" },
      count: { type: "string", default: "10" },
    },
    strict: true,
    allowPositionals: false,
  });

  const personId = values.person?.trim().toLocaleLowerCase() ?? "";
  if (personId.length === 0) {
    throw new Error(
      "Usage: cli-expand.ts --person <id> [--category <situation_category>] [--count 10]",
    );
  }

  const categoryResult = SituationCategorySchema.safeParse(values.category);
  if (!categoryResult.success) {
    throw new Error(`Invalid situation category: ${values.category}`);
  }

  const count = Number.parseInt(values.count, 10);
  if (!Number.isFinite(count) || count < 1 || count > 40) {
    throw new Error(`Invalid --count (must be 1..40): ${values.count}`);
  }

  const contextBundle = await loadGlitterContextFromS3(
    resolveGlitterContextS3ConfigFromEnv(),
  );
  const styleContext = contextBundle.getStylePromptContext(personId);
  if (styleContext === undefined) {
    throw new Error(
      `No style card found in @shepherdjerred/glitter-context for "${personId}"`,
    );
  }

  getBridgeModel(BRIDGE_MODEL_ID);
  requireCredentialsFor(BRIDGE_MODEL_ID);
  const runtime = createGlitterLlmRuntime();
  const prompt = buildExpansionPrompt(
    personId,
    categoryResult.data,
    count,
    styleContext,
  );

  const result = await generateValidatedObject(runtime, {
    model: BRIDGE_MODEL_ID,
    workload: "iw4x-glitter-expand",
    schema: PhraseExpansionResponseSchema,
    schemaName: "PhraseExpansionResponse",
    system: prompt.instructions,
    prompt: prompt.input,
  });

  const proposed = dedupePhrases(result.object.phrases);

  process.stdout.write(
    `${JSON.stringify(
      {
        person: personId,
        category: categoryResult.data,
        model: BRIDGE_MODEL_ID,
        phrases: proposed,
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
