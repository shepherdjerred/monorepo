import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  createTestBroker,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { offerGuardUpdate } from "#src/guard/update.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";
import { createGuardInstaller } from "#src/vault/guard-release.ts";

const makeTempDir = useTempDirFactory("iris-guard-update-");

async function makeRelease(content: string) {
  const dir = await makeTempDir();
  await writeFile(path.join(dir, "iris-guard"), content);
  const file = path.join(dir, `${randomUUID()}.tar`);
  await spawnAndCapture(["/usr/bin/tar", "-cf", file, "-C", dir, "iris-guard"]);
  const data = await readFile(file);
  return { file, sha256: createHash("sha256").update(data).digest("hex") };
}

async function setUp() {
  const root = await makeTempDir();
  const old = "a".repeat(64);
  await mkdir(path.join(root, "releases", old), { recursive: true });
  await writeFile(path.join(root, "releases", old, "iris-guard"), "old");
  await symlink(`releases/${old}`, path.join(root, "current"));
  const restart = vi.fn(() => Promise.resolve());
  const guard = createGuardInstaller(root, restart);
  const irisHome = await makeTempDir();
  const made = await createTestBroker(irisHome, {}, guard);
  const read = () => readFile(path.join(root, "current", "iris-guard"), "utf8");
  return { ...made, guard, old, read, restart, root };
}

it("installs a staged guard only after its exact hash was approved", async () => {
  const t = await setUp();
  const release = await makeRelease("new");
  const config = { guardReleasePath: release.file };
  const offer = offerGuardUpdate(config, t.broker.permissions);
  const task = await waitForTask(t.broker);
  expect(task.durations).toEqual(["once"]);
  expect(task.items).toMatchObject([
    { kind: "guard_update", fingerprint: release.sha256 },
  ]);
  expect(await t.read()).toBe("old");
  t.vault.approve(task, "once");
  expect(await offer).toBe("installed");
  expect([await t.read(), t.restart.mock.calls.length]).toEqual(["new", 1]);
  expect(await readlink(path.join(t.root, "current"))).toBe(
    `releases/${release.sha256}`,
  );
  expect(await offerGuardUpdate(config, t.broker.permissions)).toBe("none");
  t.store.close();
});

it("refuses an unapproved release, and one swapped after approval", async () => {
  const t = await setUp();
  const release = await makeRelease("new");
  const install = () =>
    t.vault.client.installGuard({
      chatId: "home",
      sha256: release.sha256,
      path: release.file,
    });
  await expect(install()).rejects.toThrow("not approved");

  const offer = offerGuardUpdate(
    { guardReleasePath: release.file },
    t.broker.permissions,
  );
  const task = await waitForTask(t.broker);
  const swapped = await makeRelease("evil");
  await chmod(release.file, 0o600);
  await writeFile(release.file, await readFile(swapped.file));
  t.vault.approve(task, "once");
  await expect(offer).rejects.toThrow("isn't the version you approved");
  expect([await t.read(), t.restart.mock.calls.length]).toEqual(["old", 0]);
  t.store.close();
});

it.each([
  ["guard_update", "ha:light"],
  ["ha_call", "guard:update"],
] as const)("names a %s for %s as a guard update", async (kind, scopeKey) => {
  const t = await setUp();
  const task = await t.vault.client.createTask({
    chatId: "home",
    title: "Turn on a light",
    items: [
      {
        type: "action",
        kind,
        scopeKey,
        scopeLabel: "Lights",
        label: "Turn on a light",
        fingerprint: "b".repeat(64),
        onceOnly: false,
        details: {},
      },
    ],
  });
  expect(task.items).toMatchObject([
    {
      kind: "guard_update",
      label: "Install a new version of the Iris guard",
      onceOnly: true,
    },
  ]);
  t.store.close();
});
