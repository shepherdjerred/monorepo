import { cp } from "node:fs/promises";
import path from "node:path";
import { docker } from "@shepherdjerred/mc-harness/providers/docker/docker-cli.ts";
import { serverImage } from "@shepherdjerred/mc-harness/pins.ts";

export async function stageWorld(
  source: string,
  stagingDir: string,
  containerId: string,
): Promise<void> {
  const copy = path.join(stagingDir, "world");
  await cp(source, copy, { recursive: true });
  // Paper 26.3 stores named dimensions within this shared save. Docker creates
  // or merges the root directory while the container is stopped.
  await docker(["cp", copy, `${containerId}:/data/`]);
  // Windows host modes do not survive docker cp. Make the disposable Linux save writable
  // for Paper before the server tries to acquire its session lock.
  await docker([
    "run",
    "--rm",
    "--volumes-from",
    containerId,
    "--user",
    "0:0",
    "--entrypoint",
    "chmod",
    serverImage,
    "-R",
    "a+rwX",
    "/data/world",
  ]);
}
