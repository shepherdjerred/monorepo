import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";

await runWithConsoleErrorReporting(async () => {
  const { startAnalyticsService } = await import("#server/index.ts");
  await startAnalyticsService();
});
