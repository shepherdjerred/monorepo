#!/usr/bin/env bun

import { readFile, writeFile } from "node:fs/promises";
import { diffImages } from "#engine/diff-image.ts";

function parseArgs(argv: readonly string[]): {
  readonly beforePath: string;
  readonly afterPath: string;
  readonly outputPath?: string | undefined;
  readonly threshold?: number | undefined;
  readonly json: boolean;
} {
  const positionals: string[] = [];
  let outputPath: string | undefined;
  let threshold: number | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if ((arg === "-o" || arg === "--output") && argv[i + 1] !== undefined) {
      outputPath = argv[i + 1];
      i += 1;
    } else if (arg === "--threshold" && argv[i + 1] !== undefined) {
      threshold = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--json") {
      json = true;
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    }
  }
  const beforePath = positionals[0];
  const afterPath = positionals[1];
  if (beforePath === undefined || afterPath === undefined) {
    throw new Error(
      "Usage: diff-cli <before.png> <after.png> [-o diff.png] [--threshold 18] [--json]",
    );
  }
  return { beforePath, afterPath, outputPath, threshold, json };
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const [beforeBytes, afterBytes] = await Promise.all([
    readFile(parsed.beforePath),
    readFile(parsed.afterPath),
  ]);
  const result = await diffImages(beforeBytes, afterBytes, parsed.threshold);
  if (parsed.outputPath !== undefined) {
    await writeFile(parsed.outputPath, result.diffPng);
  }
  const summary = {
    width: result.width,
    height: result.height,
    totalPixels: result.totalPixels,
    changedPixels: result.changedPixels,
    diffPercent: result.diffPercent,
    ...(parsed.outputPath === undefined
      ? {}
      : { outputPath: parsed.outputPath }),
  };
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${String(summary.changedPixels)}/${String(summary.totalPixels)} pixels differ (${String(summary.diffPercent)}%, ${String(summary.width)}x${String(summary.height)})\n`,
  );
  if (summary.outputPath !== undefined) {
    process.stdout.write(`Diff image written to ${summary.outputPath}\n`);
  }
}

try {
  await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
