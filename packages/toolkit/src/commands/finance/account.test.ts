import { describe, expect, test } from "vitest";
import { runAccountCommand } from "#commands/finance/account.ts";

const ACCOUNTS = [
  { id: "a1", name: "Example Checking", balance: 12.5 },
  { id: "c1", name: "Example Card", balance: -5, type: "credit_card" },
  { id: "a2", name: "Twin", balance: 0 },
  { id: "a3", name: "Twin", balance: 0 },
].map((account) => ({
  type: "checking",
  ...account,
  status: "active",
  statusReason: null,
  lastSyncedAt: null,
}));

function harness(reply?: { readonly status: number; readonly body: unknown }) {
  const lines: string[] = [];
  const posts: { url: string; body: unknown }[] = [];
  return {
    lines,
    posts,
    deps: {
      baseUrl: "https://finance.example.test",
      out: (line: string) => lines.push(line),
      fetchFn: (url: string, init?: RequestInit) => {
        if (init?.method !== "POST") {
          return Promise.resolve(Response.json({ result: { data: ACCOUNTS } }));
        }
        posts.push({
          url,
          body: JSON.parse(typeof init.body === "string" ? init.body : "null"),
        });
        return Promise.resolve(
          Response.json(reply?.body ?? { result: { data: ACCOUNTS[0] } }, {
            status: reply?.status ?? 200,
          }),
        );
      },
    },
  };
}

describe("toolkit finance account", () => {
  test("excludes an account by name with a reason", async () => {
    const { deps, posts } = harness();
    await runAccountCommand(
      ["status", "Example Checking", "excluded", "--reason", "Not mine"],
      deps,
    );
    expect(posts).toEqual([
      {
        url: "https://finance.example.test/trpc/accounts.setStatus",
        body: { id: "a1", status: "excluded", reason: "Not mine" },
      },
    ]);
  });

  test("writes to the server named by --url, in either form", async () => {
    for (const url of [
      ["--url", "https://other.example.test/"],
      ["--url=https://other.example.test/"],
    ]) {
      const { deps, posts } = harness();
      await runAccountCommand(["balance", "a1", "5", ...url], deps);
      expect(posts.map((post) => post.url)).toEqual([
        "https://other.example.test/trpc/accounts.setBalance",
      ]);
    }
  });

  test("accepts a negative balance after --", async () => {
    const { deps, posts } = harness();
    await runAccountCommand(
      ["balance", "--date", "2030-01-02", "--", "a1", "-10.25"],
      deps,
    );
    expect(posts[0]?.body).toEqual({
      id: "a1",
      balance: "-10.25",
      date: "2030-01-02",
    });
  });

  test("stores what is owed on a card below zero, and a credit above", async () => {
    const { deps, posts } = harness();
    const on = ["--date", "2030-01-02"];
    await runAccountCommand(["balance", "c1", "10.25", ...on], deps);
    await runAccountCommand(["balance", ...on, "--", "c1", "-10.25"], deps);
    await runAccountCommand(
      ["balance", "c1", "10.25", "--credit", ...on],
      deps,
    );
    expect(posts.map(({ body }) => body)).toEqual(
      ["-10.25", "-10.25", "10.25"].map((balance) => ({
        id: "c1",
        balance,
        date: "2030-01-02",
      })),
    );
    await expect(
      runAccountCommand(["balance", "a1", "5", "--credit"], deps),
    ).rejects.toThrow("on a card or loan");
  });

  test("refuses an ambiguous name, a missing reason and an unknown account", async () => {
    const { deps, posts } = harness();
    await expect(
      runAccountCommand(["merge", "Twin", "a1"], deps),
    ).rejects.toThrow("use an id");
    await expect(
      runAccountCommand(["status", "a1", "closed"], deps),
    ).rejects.toThrow("--reason");
    await expect(
      runAccountCommand(["balance", "Nope", "1"], deps),
    ).rejects.toThrow('No account named "Nope"');
    expect(posts).toEqual([]);
  });

  test("reports the server's reason for a refusal", async () => {
    const { deps } = harness({
      status: 500,
      body: { error: { message: "Balance date is in the future" } },
    });
    await expect(
      runAccountCommand(["balance", "a1", "1"], deps),
    ).rejects.toThrow("Balance date is in the future");
  });
});
