// Holds two profiles open and closes them on SIGTERM, as the services do.
import path from "node:path";
import { BrowserManager } from "#core/manager.ts";

const dir = Bun.argv[2];
if (dir === undefined) throw new Error("usage: shutdown-owner.ts <dir>");
const manager = new BrowserManager({
  hostKind: "cluster",
  profilesDir: path.join(dir, "profiles"),
  extensionsDir: path.join(dir, "extensions"),
  browsersDir: path.join(dir, "browsers"),
  recordingsDir: path.join(dir, "recordings"),
  reportsDir: path.join(dir, "reports"),
});
await manager.init();
for (const name of ["storm-promotion-a", "storm-promotion-b"]) {
  await manager.startProfile("temporal", {
    name,
    headed: false,
    humanize: false,
    extensions: false,
  });
}
process.on("SIGTERM", () => {
  void (async () => {
    await manager.shutdown();
    process.exit(0);
  })();
});
process.stdout.write("ready\n");
