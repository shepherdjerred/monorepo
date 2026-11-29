import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createQueryClient, readEndpoint } from "./api.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a refused refresh discards cached flag data until a new success", async () => {
  const client = createQueryClient();
  const schema = z.object({ revision: z.number() });
  const queryKey = ["flags-test"];
  const read = () =>
    client.query({
      queryKey,
      queryFn: () => readEndpoint("/v1/deployments/scout/production", schema),
      staleTime: 0,
    });

  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ revision: 1 }))
      .mockResolvedValueOnce(
        Response.json({ error: "Temporary failure" }, { status: 500 }),
      )
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(
        Response.json({ error: "Retry failed" }, { status: 500 }),
      )
      .mockResolvedValueOnce(Response.json({ revision: 2 })),
  );
  await expect(read()).resolves.toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("Temporary failure");
  expect(client.getQueryData(queryKey)).toEqual({ revision: 1 });
  await expect(read()).rejects.toThrow("Request failed (403)");
  await expect(read()).rejects.toThrow("Retry failed");
  expect(client.getQueryData(queryKey)).toBeUndefined();
  await expect(read()).resolves.toEqual({ revision: 2 });
});
