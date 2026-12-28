import { expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { connectionQueryOptions, ownerQueryOptions } from "./player-owner.tsx";

test("connection history never sends a player selector and clears cached results on logout, account switch or relink", async () => {
  const uuid = "12345678-1234-4123-8123-123456789abc";
  const other = "22345678-1234-4123-8123-123456789abc";
  const connection = {
    uuid,
    checkedAt: "2026-12-28T20:00:00.000Z",
    visits: [],
  };
  const opts = connectionQueryOptions(3, uuid);
  const client = new QueryClient();
  const observer = new QueryObserver(client, opts);
  const spy = vi.spyOn(globalThis, "fetch");
  try {
    for (const denied of [
      new Response("", { status: 403 }),
      Response.json({ viewerId: 4, connection }),
      Response.json({
        viewerId: 3,
        connection: { ...connection, uuid: other },
      }),
      new Response("", { status: 503 }),
    ]) {
      spy
        .mockResolvedValueOnce(Response.json({ viewerId: 3, connection }))
        .mockResolvedValueOnce(denied);
      const verified = await observer.refetch();
      expect(verified.data).toEqual({
        kind: "data",
        value: connection,
      });
      await observer.refetch();
      const cached = client.getQueryData(opts.queryKey);
      expect(cached).toMatchObject({ kind: "unavailable" });
      expect(cached).not.toHaveProperty("value");
    }
    for (const [url, init] of spy.mock.calls) {
      expect(url).toBe("https://ts-mc.net/storm-stats/connection");
      expect(init).toMatchObject({ cache: "no-store", credentials: "include" });
      expect(init?.body).toBeUndefined();
    }
    expect(opts.queryKey).not.toEqual(connectionQueryOptions(4, uuid).queryKey);
    expect(opts.queryKey).not.toEqual(
      connectionQueryOptions(3, other).queryKey,
    );
    expect(opts.gcTime).toBe(0);
  } finally {
    observer.destroy();
    client.clear();
    spy.mockRestore();
  }
});

test("private social queries send no identifiers and reject a changed viewer or linked player", async () => {
  const uuid = "12345678-1234-4123-8123-123456789abc";
  const other = "22345678-1234-4123-8123-123456789abc";
  const social = {
    uuid,
    friends: [],
    updatedAt: "2026-03-08T13:00:00.000Z",
    checkedAt: "2026-03-08T13:09:00.000Z",
  };
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ viewerId: 3, social }))
    .mockResolvedValueOnce(Response.json({ viewerId: 4, social }))
    .mockResolvedValueOnce(
      Response.json({ viewerId: 3, social: { ...social, uuid: other } }),
    )
    .mockResolvedValueOnce(new Response("", { status: 403 }))
    .mockResolvedValueOnce(
      Response.json({
        viewerId: 3,
        social: { ...social, checkedAt: "2026-03-08T13:10:00.001Z" },
      }),
    );
  const opts = ownerQueryOptions(3, uuid);
  const client = new QueryClient();
  const observer = new QueryObserver(client, opts);
  try {
    const { data } = await observer.refetch();
    if (data?.kind !== "data")
      throw new Error("Expected a verified social response");
    expect(data.value).toMatchObject(social);
    expect(data.value.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(spy).toHaveBeenCalledWith(
      "https://ts-mc.net/storm-stats/social",
      expect.objectContaining({ cache: "no-store", credentials: "include" }),
    );
    for (const message of [
      "Could not verify",
      "changed",
      "Could not verify",
      "Could not verify",
    ]) {
      await observer.refetch();
      const cached = client.getQueryData(opts.queryKey);
      expect(cached).toMatchObject({
        kind: "unavailable",
        error: expect.objectContaining({
          message: expect.stringContaining(message),
        }),
      });
      expect(cached).not.toHaveProperty("value");
    }
    expect(opts.queryKey).not.toEqual(ownerQueryOptions(4, uuid).queryKey);
    expect(opts.queryKey).not.toEqual(ownerQueryOptions(3, other).queryKey);
    expect(opts.gcTime).toBe(0);
  } finally {
    observer.destroy();
    client.clear();
    spy.mockRestore();
  }
});
