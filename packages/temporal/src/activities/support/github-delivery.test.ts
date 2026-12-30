import { describe, expect, test, vi } from "vitest";
import type { FetchLike } from "#lib/github-app-token.ts";
import { processSupportGitHubDelivery } from "./github-delivery.ts";

const environment = {
  SUPPORT_GITHUB_DELIVERY_TOKEN: "fixture-dedicated-support-token-for-tests",
  SUPPORT_GITHUB_APP_ID: "1200",
  SUPPORT_GITHUB_APP_INSTALLATION_ID: "800",
  SUPPORT_GITHUB_APP_PRIVATE_KEY: "fixture private key",
};
const repository = {
  full_name: "shepherdjerred/monorepo",
  private: false,
  visibility: "public",
};
const issue = {
  number: 752,
  user: { id: 219_090, login: "visitor", type: "User" },
  author_association: "NONE",
  labels: [{ name: "scout-support" }],
};
const work = {
  id: "47db94d9-8d66-41e4-9afb-cc5bc22751b0",
  attemptId: "b258dd98-22c6-4c50-968f-71157803fd68",
  caseId: "SUP-429",
  body: "This is the exact public reply approved by the operator.",
  conversationId: "https://github.com/shepherdjerred/monorepo/issues/752",
  requesterId: "github:user:219090",
};
const scope = {
  product: "scout",
  channel: "github-issue",
  environment: "prod",
};
const receipt = { id: work.caseId, revision: 4 };
const rpc = (data: unknown) => Response.json({ result: { data } });

function fixture(responses: readonly (() => Response)[]) {
  const next = [...responses];
  const fetch = vi.fn<FetchLike>(async () => {
    const response = next.shift();
    if (response === undefined) throw new Error("Unexpected adapter call");
    return response();
  });
  const mint = vi.fn(async () => ({
    token: "fixture-installation-token",
    expiresAt: new Date("2027-01-01"),
  }));
  return {
    fetch,
    mint,
    run: () =>
      processSupportGitHubDelivery({
        env: environment,
        signal: new AbortController().signal,
        fetch,
        mint,
      }),
  };
}

function requestBody(call: [string, RequestInit] | undefined): unknown {
  const body = call?.[1].body;
  return typeof body === "string" ? JSON.parse(body) : undefined;
}

describe("approved GitHub Support delivery", () => {
  test("posts the approved body on its current public issue and records a receipt", async () => {
    const { fetch, mint, run } = fixture([
      () => rpc(work),
      () => Response.json(repository),
      () => Response.json(issue),
      () => Response.json({ id: 813 }, { status: 201 }),
      () => rpc(receipt),
    ]);
    await expect(run()).resolves.toBe("delivered");
    expect(mint).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        permissions: { issues: "write" },
        repositories: ["monorepo"],
      }),
    );
    const calls = fetch.mock.calls;
    expect(
      calls.map(([url, init]) => [new URL(url).pathname, init.method]),
    ).toEqual([
      ["/trpc/adapters.claimDelivery", "POST"],
      ["/repos/shepherdjerred/monorepo", "GET"],
      ["/repos/shepherdjerred/monorepo/issues/752", "GET"],
      ["/repos/shepherdjerred/monorepo/issues/752/comments", "POST"],
      ["/trpc/adapters.updateDelivery", "POST"],
    ]);
    expect(requestBody(calls[3])).toEqual({ body: work.body });
    expect(requestBody(calls[4])).toEqual({
      ...scope,
      id: work.id,
      attemptId: work.attemptId,
      state: "delivered",
      externalReceipt: `${work.conversationId}#issuecomment-813`,
    });
  });

  test.each([
    { ...issue, labels: [{ name: "other-label" }] },
    { ...issue, pull_request: {} },
    { ...issue, user: { ...issue.user, id: 999 } },
    { ...issue, author_association: "MEMBER" },
  ])("fails a claim whose target is no longer eligible", async (current) => {
    const { fetch, run } = fixture([
      () => rpc(work),
      () => Response.json(repository),
      () => Response.json(current),
      () => rpc(receipt),
    ]);
    await expect(run()).resolves.toBe("failed");
    expect(fetch.mock.calls.map(([url]) => url)).not.toContain(
      "https://api.github.com/repos/shepherdjerred/monorepo/issues/752/comments",
    );
    expect(requestBody(fetch.mock.calls.at(-1))).toMatchObject({
      state: "failed",
    });
  });

  test("rejects a target outside the canonical repository without reading GitHub", async () => {
    const { fetch, mint, run } = fixture([
      () =>
        rpc({
          ...work,
          conversationId: "https://github.com/fork/monorepo/issues/752",
        }),
      () => rpc(receipt),
    ]);
    await expect(run()).resolves.toBe("failed");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mint).not.toHaveBeenCalled();
  });

  test("settles an ambiguous send without sending again and retries only settlement", async () => {
    const { fetch, run } = fixture([
      () => rpc(work),
      () => Response.json(repository),
      () => Response.json(issue),
      () => {
        throw new Error("fixture disconnect after POST");
      },
      () => new Response("fixture lost ACK", { status: 502 }),
      () => rpc(receipt),
      () => rpc(null),
    ]);
    await expect(run()).resolves.toBe("unknown");
    await expect(run()).resolves.toBe("idle");
    const calls = fetch.mock.calls;
    expect(calls.filter(([url]) => url.endsWith("/comments"))).toHaveLength(1);
    expect(requestBody(calls[4])).toEqual({
      ...scope,
      id: work.id,
      attemptId: work.attemptId,
      state: "unknown",
    });
    expect(requestBody(calls[5])).toEqual(requestBody(calls[4]));
    expect(requestBody(calls[6])).not.toEqual(requestBody(calls[0]));
  });
});
