import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { generateModArtifacts } from "./generate-gsc.ts";
import { ALL_PERSONAS, PAIR_BANTER } from "./personas.ts";

function countNonEmptyLines(content: string): number {
  return content.split("\n").filter((line) => line.trim().length > 0).length;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      out: { type: "string" },
    },
    strict: true,
  });

  if (values.out === undefined || values.out.trim().length === 0) {
    process.stderr.write("Usage: cli-generate.ts --out <mod-output-dir>\n");
    process.exit(1);
  }

  const outDir = path.resolve(values.out);
  const chatDir = path.join(outDir, "scriptdata", "glitter_chat");
  const scriptsDir = path.join(outDir, "scripts", "mp");

  const artifacts = generateModArtifacts(ALL_PERSONAS, PAIR_BANTER);

  await rm(chatDir, { recursive: true, force: true });
  await mkdir(chatDir, { recursive: true });
  await mkdir(scriptsDir, { recursive: true });

  await Bun.write(path.join(outDir, "bots.txt"), artifacts.botsTxt);
  await Bun.write(
    path.join(scriptsDir, "glitter_personalities.gsc"),
    artifacts.gscSource,
  );

  let totalPersonaPhrases = 0;
  let totalPairLines = 0;

  for (const [filename, content] of Object.entries(artifacts.chatFiles)) {
    await Bun.write(path.join(chatDir, filename), content);
    const lineCount = countNonEmptyLines(content);
    if (filename.startsWith("pair__")) {
      totalPairLines += lineCount;
    } else {
      totalPersonaPhrases += lineCount;
    }
  }

  const botCount = countNonEmptyLines(artifacts.botsTxt);
  const chatFileCount = Object.keys(artifacts.chatFiles).length;

  process.stdout.write(
    [
      `Generated IW4x Glitter Bots mod artifacts in ${outDir}`,
      `  Personas:        ${String(botCount)}`,
      `  Persona phrases: ${String(totalPersonaPhrases)}`,
      `  Pair banter:     ${String(totalPairLines)}`,
      `  Chat files:      ${String(chatFileCount)}`,
      `  GSC bytes:       ${String(artifacts.gscSource.length)}`,
    ].join("\n") + "\n",
  );
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
