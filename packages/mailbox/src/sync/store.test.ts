import { describe, expect, test } from "vitest";
import { InMemoryMailboxStore } from "./store.ts";

describe("InMemoryMailboxStore", () => {
  test("listFolders returns folders sorted by folderPath ascending", async () => {
    const store = new InMemoryMailboxStore();
    await store.getOrCreateFolder("acct-1", "Trash");
    await store.getOrCreateFolder("acct-1", "INBOX");
    await store.getOrCreateFolder("acct-1", "Archive");
    await store.getOrCreateFolder("acct-2", "Sent");

    const acct1Folders = await store.listFolders("acct-1");
    expect(acct1Folders.map((f) => f.folderPath)).toEqual([
      "Archive",
      "INBOX",
      "Trash",
    ]);

    const allFolders = await store.listFolders();
    expect(allFolders.map((f) => f.folderPath)).toEqual([
      "Archive",
      "INBOX",
      "Sent",
      "Trash",
    ]);
  });

  test("updateFolderCursor rejects asynchronously when folder is missing", async () => {
    const store = new InMemoryMailboxStore();
    const pending = store.updateFolderCursor("missing-folder", {
      folderPath: "INBOX",
      uidValidity: 1n,
      highestModSeq: 2n,
      lastSeenUid: 3,
    });
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toThrow(
      "MailboxFolder missing-folder not found",
    );
  });

  test("moveMessageWithEvent rejects asynchronously when message is missing", async () => {
    const store = new InMemoryMailboxStore();
    const folder = await store.getOrCreateFolder("acct-1", "Suspected Spam");
    const pending = store.moveMessageWithEvent({
      messageId: "missing-message",
      targetFolderId: folder.id,
      targetFolderPath: folder.folderPath,
      newUid: 42,
    });
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toThrow(
      "MailboxMessage missing-message not found",
    );
  });
});
