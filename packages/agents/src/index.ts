import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";

await runWithConsoleErrorReporting(async () => {
  const { main } = await import("#server/index.ts");
  await main();
});
