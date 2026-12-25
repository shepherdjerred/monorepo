import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { RunSchema, type CaptureRun } from "#protocol/capture-run.ts";

export async function save(directory: string, run: CaptureRun): Promise<void> {
  const temporary = path.join(directory, "run.next.json");
  await Bun.write(temporary, JSON.stringify(run, null, 2));
  await rename(temporary, path.join(directory, "run.json"));
}

export async function initializeRun(
  directory: string,
  input: CaptureRun,
): Promise<void> {
  await mkdir(directory, { mode: 0o700 });
  await save(directory, RunSchema.parse(input));
}
