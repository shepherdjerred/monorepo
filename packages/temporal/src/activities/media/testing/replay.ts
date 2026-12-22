import path from "node:path";
import { historyToJSON } from "@temporalio/common/proto-utils";
import { replayWorkflowFile } from "./process.ts";
import { assertPrivateHistory } from "./history.ts";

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
