import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { expect, it } from "vitest";
import {
  createPrisma,
  disconnectPrisma,
} from "@discord-plays-mario-kart/backend/database/index.ts";
import { initializeDatabase } from "#src/database.ts";

function isWindowsBusyError(error: unknown): boolean {
  return (
    process.platform === "win32" &&
    error instanceof Error &&
    "code" in error &&
    error.code === "EBUSY"
  );
}

async function removeTemporaryDirectory(root: string): Promise<void> {
  try {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch (error) {
    // @prisma/adapter-libsql retains native SQLite handles until process exit;
    // POSIX unlinks open files immediately, while Windows returns EBUSY.
    if (!isWindowsBusyError(error)) throw error;
  }
}

it("initializes a fresh database and preserves player and race history on restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "arcade-database-"));
  const file = path.join(root, "arcade.db");
  const db = createPrisma(`file:${file}`);
  try {
    await initializeDatabase(file);
    await db.player.create({
      data: { discordId: "123", username: "alice", name: "Alice" },
    });
    await db.race.create({
      data: { guildId: "456", courseId: 0, gameMode: "versus", humanCount: 1 },
    });
    await initializeDatabase(file);
    expect(await db.player.count()).toBe(1);
    const recorded = await db.race.findFirst();
    expect(recorded?.gameId).toBe("mk64");
    expect(await db.smashMatch.count()).toBe(0);
  } finally {
    await disconnectPrisma();
    await removeTemporaryDirectory(root);
  }
}, 30_000);
