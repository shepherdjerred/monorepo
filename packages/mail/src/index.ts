import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";

const running = await runWithConsoleErrorReporting(async () => {
  const { startMailServer } = await import("./server/server.ts");
  return startMailServer();
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.warn(`mail received ${signal}; shutting down`);
  await running.stop();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
