import { runWithTrackerErrors } from "#infrastructure/observability.ts";

await runWithTrackerErrors(async () => {
  await import("./main.ts");
});
