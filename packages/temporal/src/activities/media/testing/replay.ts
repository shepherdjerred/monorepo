import assert from "node:assert/strict";
import path from "node:path";
import { historyToJSON } from "@temporalio/common/proto-utils";
import { replayWorkflowFile } from "./process.ts";
import {
  assertPrivateHistory,
  assertScopedMovieActivityBudgets,
} from "./history.ts";

/** Replay the original history with a credentialless Node process after checking actual payloads. */
export async function verifyMovieHistory(
  history: Parameters<typeof historyToJSON>[0],
  options: {
    node: string;
    script: string;
    directory: string;
    name: string;
    childEnvironment: { PATH: string };
  },
) {
  assert.match(options.name, /^[a-z0-9-]+$/u);
  assertScopedMovieActivityBudgets(history);
  const serialized = historyToJSON(history);
  assertPrivateHistory(serialized, [
    "magnet:",
    "Workflow.Fixture",
    "synthetic-workflow-release",
    "synthetic-managed-release",
    "library_management",
    "profileVersionAtCapture",
    "selectionHash",
    "encryptedSource",
    "/data/movies",
    "/downloads/media",
    "Synthetic human caption",
  ]);
  const target = path.join(options.directory, `${options.name}.json`);
  await Bun.write(target, serialized);
  await replayWorkflowFile({ ...options, filename: target });
}

export async function verifyMovieHistories(
  entries: readonly {
    name: string;
    history: Parameters<typeof historyToJSON>[0];
  }[],
  options: {
    node: string;
    script: string;
    directory: string;
    childEnvironment: { PATH: string };
  },
) {
  for (const entry of entries) {
    await verifyMovieHistory(entry.history, {
      ...options,
      name: entry.name,
    });
  }
}

export async function replayPrivateHistoryFile(
  rawHistory: Parameters<typeof historyToJSON>[0],
  forbidden: readonly string[],
  options: {
    node: string;
    script: string;
    directory: string;
    childEnvironment: { PATH: string };
  },
) {
  const history = historyToJSON(rawHistory);
  assertPrivateHistory(history, forbidden);
  const historyPath = path.join(options.directory, "history.json");
  await Bun.write(historyPath, history);
  await replayWorkflowFile({
    node: options.node,
    script: options.script,
    filename: historyPath,
    childEnvironment: options.childEnvironment,
  });
}
