import { scoutPrebuiltWorkflowOptions } from "./workflow-bundle.ts";
import {
  runScoutWorkflowWorker,
  runScoutWorkflowWorkerEntrypoint,
} from "./workflow-worker-aot.ts";

await runScoutWorkflowWorkerEntrypoint(() =>
  runScoutWorkflowWorker({
    runtime: "bun",
    resolveWorkflowCode: async () => {
      const prebuilt = await scoutPrebuiltWorkflowOptions(undefined);
      return (
        prebuilt ?? {
          workflowsPath: new URL(
            import.meta.resolve("@scout-for-lol/temporal/workflows"),
          ).pathname,
        }
      );
    },
  }),
);
