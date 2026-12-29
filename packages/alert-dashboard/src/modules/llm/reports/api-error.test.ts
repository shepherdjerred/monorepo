import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { mutateLlmJson } from "#modules/llm/api.ts";
import {
  LlmApiError,
  UNCONFIRMED_WRITE,
  UnconfirmedWriteError,
} from "./api-error.ts";

const write = () =>
  mutateLlmJson("/keys", "POST", z.object({ id: z.string() }), {});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mutateLlmJson", () => {
  it.each([
    ["a lost connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "a page from a proxy",
      () => Promise.resolve(new Response("", { status: 502 })),
    ],
    [
      "Hub's own timeout",
      () => Promise.resolve(Response.json({ error: "late" }, { status: 504 })),
    ],
    ["an answer cut short", () => Promise.resolve(new Response('{"id":'))],
  ])("leaves the outcome open after %s, and sends once", async (_, answer) => {
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(answer);
    const failure = await write().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(UnconfirmedWriteError);
    expect(failure).toMatchObject({ message: UNCONFIRMED_WRITE });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("gives the reason of a refusal", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { error: { message: "duplicate record" } },
        { status: 400 },
      ),
    );
    const failure = await write().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LlmApiError);
    expect(failure).not.toBeInstanceOf(UnconfirmedWriteError);
    expect(failure).toMatchObject({ message: "duplicate record" });
  });
});
