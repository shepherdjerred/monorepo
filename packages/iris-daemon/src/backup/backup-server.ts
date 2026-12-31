import { constantTimeEqual } from "@shepherdjerred/console-server";
import { createIrisBackup } from "#src/backup/create-backup.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

const BACKUP_PATH = "/backup";

/** Answers one request, `POST /backup`, with an encrypted archive. */
export function createBackupHandler(options: {
  readonly irisHome: string;
  readonly token: string;
  readonly recipient: string;
}): (request: Request) => Promise<Response> {
  let running = false;
  return async (request) => {
    if (new URL(request.url).pathname !== BACKUP_PATH)
      return new Response("Not found", { status: 404 });
    const authorization = request.headers.get("Authorization") ?? "";
    if (!constantTimeEqual(authorization, `Bearer ${options.token}`))
      return new Response("Unauthorized", { status: 401 });
    if (request.method !== "POST")
      return new Response("Method not allowed", { status: 405 });
    if (running)
      return new Response("A backup is already running", { status: 409 });
    running = true;
    try {
      const backup = await createIrisBackup(options);
      try {
        const body = await Bun.file(backup.filePath).bytes();
        return new Response(body, {
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Iris-Backup-Sha256": backup.sha256,
            "X-Iris-Backup-Files": String(backup.fileCount),
            "X-Iris-Backup-Skipped": String(backup.skippedScratchCount),
          },
        });
      } finally {
        await backup.dispose();
      }
    } catch (error) {
      console.error("Iris backup failed", error);
      return new Response("Backup failed", { status: 500 });
    } finally {
      running = false;
    }
  };
}

/**
 * A listener of its own, because the cluster may reach only this port. The
 * main port trusts every caller that the tailnet lets through.
 */
export function startBackupServer(
  config: IrisDaemonConfig,
): ReturnType<typeof Bun.serve> | null {
  const { backupToken, backupRecipient } = config;
  if (backupToken === "" || backupRecipient === "") return null;
  return Bun.serve({
    hostname: "127.0.0.1",
    port: config.backupPort,
    idleTimeout: 0,
    fetch: createBackupHandler({
      irisHome: config.irisHome,
      token: backupToken,
      recipient: backupRecipient,
    }),
  });
}
