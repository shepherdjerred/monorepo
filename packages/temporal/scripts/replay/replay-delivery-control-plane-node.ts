import { Worker } from "@temporalio/worker";
import { withTemporalOperatorClient } from "@shepherdjerred/script-kit/temporal-replay.ts";
import { z } from "zod";
import {
  controlPlaneHistory,
  controlPlaneHistoryFingerprint,
} from "#lib/delivery/platform/control-plane-history.ts";

const [deploymentId, workflowId, rawRunId] = process.argv.slice(2);
const execution = {
  deploymentId: z.string().min(1).parse(deploymentId),
  workflowId: z.string().min(1).parse(workflowId),
  runId: z.uuid().parse(rawRunId),
};
await withTemporalOperatorClient({ namespace: "prod" }, async (client) => {
  const history = await controlPlaneHistory(client, execution);
  await Worker.runReplayHistory(
    {
      workflowsPath: new URL("../../src/workflows/delivery.ts", import.meta.url)
        .pathname,
    },
    history,
    execution.workflowId,
  );
  process.stdout.write(
    `DELIVERY_CP_REPLAY_V1=${JSON.stringify({ runId: execution.runId, historySha256: controlPlaneHistoryFingerprint(history) })}\n`,
  );
});
