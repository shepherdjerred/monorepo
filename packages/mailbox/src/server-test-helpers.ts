import { InMemoryConsumerTokenStore } from "./auth/scopes.ts";
import { financeRawBody } from "./finance/relevance.ts";
import { createHandler } from "./server.ts";
import { parseRawEmail } from "./sync/parse-email.ts";
import { InProcessEventHub } from "./sync/store-types.ts";
import { InMemoryMailboxStore } from "./sync/store.ts";

export type TestEmailSpec = {
  readonly uid: number;
  readonly raw: string;
};

export async function createMailboxTestFixture(
  emails: readonly TestEmailSpec[],
) {
  const store = new InMemoryMailboxStore();
  const eventHub = new InProcessEventHub();
  const tokenStore = new InMemoryConsumerTokenStore();

  tokenStore.registerPlaintextToken({
    consumerId: "finance",
    rawToken: "finance-ro-token",
    scope: "read_only",
  });
  tokenStore.registerPlaintextToken({
    consumerId: "antispam",
    rawToken: "antispam-rw-token",
    scope: "read_move_only",
  });

  store.seedAccount({
    id: "acct-1",
    provider: "fastmail",
    emailAddress: "root@sjer.red",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    authMode: "app_password",
    transportKey: "imap_idle",
    status: "active",
    lastError: null,
  });

  const inbox = await store.getOrCreateFolder("acct-1", "INBOX", "idle");
  const insertedMessages = [];
  for (const item of emails) {
    const parsed = parseRawEmail(new TextEncoder().encode(item.raw));
    const { message } = await store.insertMessageWithEvent({
      accountId: "acct-1",
      folderId: inbox.id,
      folderPath: "INBOX",
      currentUid: item.uid,
      s3RawKey: `mailbox/acct-1/${parsed.contentSha256}.eml`,
      rawBody: financeRawBody(parsed, "INBOX"),
      parsed,
    });
    insertedMessages.push(message);
  }

  const { handle } = createHandler({ store, eventHub, tokenStore });
  return { store, eventHub, tokenStore, handle, insertedMessages };
}
