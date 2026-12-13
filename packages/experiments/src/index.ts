import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";

await runWithConsoleErrorReporting(async () => {
  await import("./bootstrap.ts");
});
