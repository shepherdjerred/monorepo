import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { forgetOnSessionChange } from "#src/lib/query/session-change.ts";

const SESSION = ["session"];
const ME = ["players", "me"];
const OLD = ["champions"];

async function signedInAs(client: QueryClient, id: string | null) {
  await client.query({
    queryKey: SESSION,
    queryFn: () => ({ user: id === null ? null : { id } }),
    staleTime: 0,
  });
}

describe("forgetOnSessionChange", () => {
  test.each([
    ["someone else", "u_blake"],
    ["nobody", null],
  ])(
    "one person's pages are gone once the session is %s",
    async (_who, next) => {
      const client = new QueryClient();
      forgetOnSessionChange(client, SESSION);
      await signedInAs(client, "u_ava");
      client.setQueryData(OLD, "Ava's champions");
      let owner = "Ava's page";
      const read = vi.fn(() => owner);
      const observer = new QueryObserver(client, {
        queryKey: ME,
        queryFn: read,
      });
      const stop = observer.subscribe(vi.fn());
      await vi.waitFor(() => {
        expect(observer.getCurrentResult().data).toBe("Ava's page");
      });

      owner = "the next page";
      await signedInAs(client, next);

      expect(client.getQueryData(OLD)).toBeUndefined();
      expect(observer.getCurrentResult().data).not.toBe("Ava's page");
      await vi.waitFor(() => {
        expect(observer.getCurrentResult().data).toBe("the next page");
      });
      expect(client.getQueryData(SESSION)).toEqual({
        user: next === null ? null : { id: next },
      });
      stop();
    },
  );

  test("the same person's pages are kept", async () => {
    const client = new QueryClient();
    forgetOnSessionChange(client, SESSION);
    client.setQueryData(OLD, "read before the session answered");
    await signedInAs(client, "u_ava");
    await signedInAs(client, "u_ava");
    expect(client.getQueryData(OLD)).toBe("read before the session answered");
  });
});
