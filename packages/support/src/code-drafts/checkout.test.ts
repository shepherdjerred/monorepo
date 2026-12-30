import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { readCodeEvidence } from "./checkout.ts";

test("reads matching committed source only within the selected product", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "support-draft-checkout-"));
  const scoutPath = "packages/scout-for-lol/src/notifications.ts";
  const mediaPath = "packages/media/src/notifications.ts";
  const source = "export const automaticNotifications = true;\n";
  function git(...args: string[]) {
    const command = Bun.spawnSync(["git", ...args], {
      cwd: root,
      stderr: "pipe",
      windowsHide: true,
    });
    if (!command.success)
      throw new Error(new TextDecoder().decode(command.stderr));
  }
  try {
    for (const product of ["scout-for-lol", "media"]) {
      await mkdir(path.join(root, "packages", product, "src"), {
        recursive: true,
      });
    }
    await writeFile(path.join(root, scoutPath), source);
    await writeFile(path.join(root, mediaPath), source);
    git("init");
    git("add", "packages");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "Fixture",
    );
    await writeFile(
      path.join(root, scoutPath),
      "export const localOnlyNotifications = false;\n",
    );
    await writeFile(
      path.join(root, "packages/scout-for-lol/src/untracked.ts"),
      source,
    );
    const result = await readCodeEvidence(
      root,
      "scout",
      "Does Scout have automatic notifications?",
    );
    expect(result.excerpts).toEqual([
      { path: scoutPath, line: 1, excerpt: source },
    ]);
    expect(result.revision).toMatch(/^[a-f0-9]{40}$/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
