import { describe, expect, test } from "vitest";
import { MicrosoftGraphTransport } from "./ms-graph.ts";
import type { AccountConnectionConfig } from "./types.ts";

const account: AccountConnectionConfig = {
  accountId: "acct:live@example.com",
  provider: "outlook_live",
  emailAddress: "live@example.com",
  imapHost: "outlook.office365.com",
  imapPort: 993,
  authMode: "xoauth2",
  transportKey: "ms_graph",
  credentials: {
    authMode: "xoauth2",
    username: "live@example.com",
    accessToken: "synthetic-token",
  },
  watchedFolders: [],
};

const preconnect = () => {
  // Nothing to warm up.
};

const folders = [{ id: "inbox id/1", displayName: "Inbox" }];

function setup() {
  const requested: string[] = [];
  const respond = (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url);
    return Promise.resolve(
      Response.json({
        value: url.includes("/me/mailFolders?") ? folders : [],
      }),
    );
  };
  const transport = new MicrosoftGraphTransport({
    fetchImpl: Object.assign(respond, { preconnect }),
  });
  const read = (folderPath: string) =>
    transport.fetchDelta(account, {
      folderPath,
      uidValidity: null,
      highestModSeq: null,
      lastSeenUid: 0,
    });
  return { requested, read };
}

describe("reading an Outlook folder", () => {
  test("asks for it by its id, encoded once", async () => {
    const { requested, read } = setup();
    await read("INBOX");
    expect(requested.at(-1)).toContain(
      "/me/mailFolders/inbox%20id%2F1/messages/delta",
    );
  });

  test("says a missing folder is missing, and requests nothing from it", async () => {
    const { requested, read } = setup();
    await expect(read("Suspected Spam")).rejects.toThrow("not found");
    expect(requested).toHaveLength(1);
  });
});
