import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { generateHybridIdentity, identityToRecipient } from "age-encryption";
import { describe, expect, it } from "vitest";
import { restoreBackup } from "#scripts/restore-backup.ts";
import { stageBackupFiles } from "#src/backup/backup-files.ts";
import { createBackupHandler } from "#src/backup/backup-server.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-backup-");
const TOKEN = "example-token";
const MIB = 1024 * 1024;

async function setup() {
  const { config, store } = await createFixtureStore(await makeTempDir());
  const { irisHome } = config;
  await store.createTopic({
    title: "Harbour walk",
    modelId: "example-model",
    modelTier: "fast",
    ephemeral: false,
  });
  await Bun.write(path.join(irisHome, "skills/example.md"), "Private skill");
  await Bun.write(path.join(irisHome, "secrets/env"), "API_KEY=example");
  await Bun.write(path.join(irisHome, "secrets/apns.json"), "{}");
  await store.ios.register({
    installationId: crypto.randomUUID(),
    environment: "sandbox",
    token: "ab".repeat(32),
  });
  store.ios.reserveShare("share", "digest", "home");
  store.ios.acceptShare("share");
  await Bun.write(path.join(irisHome, "app/bin/tool"), "binary");
  const scratch = path.join(irisHome, "chats/home/scratch");
  await Bun.write(path.join(scratch, "notes.txt"), "small");
  await Bun.write(path.join(scratch, "video.bin"), new Uint8Array(51 * MIB));
  const identity = await generateHybridIdentity();
  const handler = createBackupHandler({
    irisHome,
    token: TOKEN,
    recipient: await identityToRecipient(identity),
  });
  const request = (init: RequestInit = {}, url = "/backup") =>
    handler(
      new Request(`http://localhost${url}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}` },
        ...init,
      }),
    );
  return { config, store, identity, request, irisHome };
}

describe("Iris backup", () => {
  it("restores chats and private files, without secrets or large scratch", async () => {
    const { config, store, identity, request, irisHome } = await setup();
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Iris-Backup-Skipped")).toBe("1");
    const bytes = await response.bytes();
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(
      response.headers.get("X-Iris-Backup-Sha256") ?? "",
    );

    const work = await makeTempDir();
    const archive = path.join(work, "backup.age");
    await Bun.write(archive, bytes);
    const target = path.join(work, "restored");
    await restoreBackup({ archive, identity, target });

    const read = (file: string) => Bun.file(path.join(target, file)).text();
    expect(await read("skills/example.md")).toBe("Private skill");
    expect(await read("chats/home/scratch/notes.txt")).toBe("small");
    const names = await readdir(target);
    expect(names).not.toContain("secrets");
    expect(names).not.toContain("app");
    await expect(
      stat(path.join(target, "chats/home/scratch/video.bin")),
    ).rejects.toThrow("ENOENT");

    const restored = new FileSqliteSessionStore({
      ...config,
      irisHome: target,
      secretsDir: path.join(target, "secrets"),
      chatsDir: path.join(target, "chats"),
      indexDbPath: path.join(target, "index.sqlite"),
    });
    await restored.ios.loadRegistrations();
    expect(restored.listSessions()).toEqual(store.listSessions());
    expect(restored.ios.getShare("share")).toEqual(store.ios.getShare("share"));
    expect(restored.ios.devices()).toHaveLength(0);
    restored.close();
    store.close();
    expect(await readdir(path.join(irisHome, "cache"))).toEqual([]);
  });

  it("lists what it archived when files changed after the listing", async () => {
    const [home, staged] = await Promise.all([makeTempDir(), makeTempDir()]);
    await Bun.write(path.join(home, "chats/home/meta.json"), "{}");
    const files = await stageBackupFiles(home, staged, [
      { path: "chats/home/meta.json", bytes: 900 },
      { path: "chats/home/scratch/deleted.txt", bytes: 5 },
    ]);
    expect(files).toEqual([{ path: "chats/home/meta.json", bytes: 2 }]);
    expect(
      await Bun.file(path.join(staged, "chats/home/meta.json")).text(),
    ).toBe("{}");
  });

  it("serves nothing without the token, and nothing but the backup", async () => {
    const { store, request } = await setup();
    const wrong = { headers: { Authorization: "Bearer wrong" } };
    const statuses = await Promise.all([
      request(wrong),
      request({ headers: {} }),
      request({}, "/trpc/sessions.list"),
      request({ method: "GET" }),
    ]);
    expect(statuses.map((response) => response.status)).toEqual([
      401, 401, 404, 405,
    ]);
    store.close();
  });

  it("refuses to restore over existing files", async () => {
    const target = await makeTempDir();
    await mkdir(path.join(target, "chats"));
    await expect(
      restoreBackup({ archive: "unused", identity: "unused", target }),
    ).rejects.toThrow("not empty");
  });
});
