import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";

await runWithServerErrors(async () => {
  await import("./main.ts");
});
