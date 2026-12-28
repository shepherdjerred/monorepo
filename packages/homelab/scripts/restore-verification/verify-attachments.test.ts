import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { verifyAttachments } from "./verify-attachments.ts";

async function withFiles(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "verify-attachments-"));
  try {
    await Bun.write(path.join(root, "attachments", "good"), "data");
    await Bun.write(path.join(root, "attachments", "wrong-size"), "x");
    await Bun.write(path.join(root, "attachments", "wrong-hash"), "abcd");
    await Bun.write(
      path.join(root, "internal_data", "attachments", "0", "1-ab.data"),
      "data",
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("checks Tracker attachment sizes and checksums against the recovered database", async () => {
  await withFiles(async (root) => {
    const sha256 = new Bun.CryptoHasher("sha256").update("data").digest("hex");
    const rows = ["good", "absent", "wrong-size", "wrong-hash"].map(
      (filename) =>
        JSON.stringify({
          path: `attachments/${filename}`,
          sizeBytes: 4,
          sha256,
        }),
    );
    await expect(
      verifyAttachments("tracker", root, rows.join("\n")),
    ).resolves.toEqual({
      checked: 4,
      verified: 1,
      missing: 1,
      sizeMismatch: 1,
      checksumMismatch: 1,
    });
  });
});

test("checks the XenForo default attachment path and size", async () => {
  await withFiles(async (root) => {
    const row = JSON.stringify({
      path: "internal_data/attachments/0/1-ab.data",
      sizeBytes: 4,
    });
    await expect(
      verifyAttachments("storm-forum", root, row),
    ).resolves.toMatchObject({
      checked: 1,
      verified: 1,
    });
  });
});

test.each([
  "../file",
  "/absolute",
  "attachments/../../file",
  String.raw`C:\file`,
  null,
])(
  "rejects malformed, unresolved, or escaping references (%s)",
  async (filename) => {
    const row = JSON.stringify({ path: filename, sizeBytes: 4 });
    await expect(verifyAttachments("storm-forum", ".", row)).rejects.toThrow(
      "Invalid attachment record at line 1",
    );
  },
);

test("does not follow a symlink to files outside the restored copy", async () => {
  await withFiles(async (root) => {
    await symlink(tmpdir(), path.join(root, "escape"));
    const row = JSON.stringify({ path: "escape", sizeBytes: 4 });
    await expect(verifyAttachments("storm-forum", root, row)).rejects.toThrow(
      "Attachment is outside the restore directory",
    );
  });
});
