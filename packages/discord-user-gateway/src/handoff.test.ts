import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  checkUserToken,
  logoutUserToken,
  mintHandoffToken,
} from "./handoff.ts";
import { DiscordRateLimitError } from "./rest.ts";

const HeadersRecordSchema = z.record(z.string(), z.string());
const JsonObjectSchema = z.record(z.string(), z.unknown());

function extractHeaders(init: RequestInit | undefined): Record<string, string> {
  const parsed = HeadersRecordSchema.safeParse(init?.headers);
  return parsed.success ? parsed.data : {};
}

function extractJsonBody(
  init: RequestInit | undefined,
): Record<string, unknown> {
  if (typeof init?.body !== "string") return {};
  return JsonObjectSchema.parse(JSON.parse(init.body));
}

describe("Discord token check & handoff flow", () => {
  it("checkUserToken uses minimal headers with no X-Super-Properties and parses sessions", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchMock = vi.fn(
      (url: string, init?: RequestInit): Promise<Response> => {
        calls.push({ url, headers: extractHeaders(init) });
        if (url.endsWith("/users/@me")) {
          return Promise.resolve(
            Response.json(
              { id: "1001", username: "testbot", discriminator: "0" },
              { status: 200 },
            ),
          );
        }
        if (url.endsWith("/auth/sessions")) {
          return Promise.resolve(
            Response.json(
              {
                user_sessions: [
                  {
                    id_hash: "hash-1",
                    approx_last_used_time: "2026-12-30T20:00:00.000Z",
                    client_info: {
                      os: "Mac OS X",
                      platform: "Safari",
                      location: "Seattle, WA, US",
                    },
                  },
                ],
              },
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      },
    );

    const result = await checkUserToken({
      token: "safari-source-token",
      apiBaseUrl: "https://api.example.test/v9",
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      user: { id: "1001", username: "testbot", tag: "testbot" },
      sessions: [
        {
          idHash: "hash-1",
          os: "Mac OS X",
          platform: "Safari",
          location: "Seattle, WA, US",
          approxLastUsedTime: "2026-12-30T20:00:00.000Z",
        },
      ],
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.headers["Authorization"]).toBe("safari-source-token");
      expect(call.headers["X-Super-Properties"]).toBeUndefined();
      expect(call.headers["Sec-CH-UA"]).toBeUndefined();
    }
  });

  it("mintHandoffToken creates with minimal headers and exchanges with target profile + no Authorization", async () => {
    const requests: {
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }[] = [];

    const fetchMock = vi.fn(
      (url: string, init?: RequestInit): Promise<Response> => {
        requests.push({
          url,
          headers: extractHeaders(init),
          body: extractJsonBody(init),
        });
        if (url.endsWith("/auth/handoff")) {
          return Promise.resolve(
            Response.json({ handoff_token: "ho-123" }, { status: 200 }),
          );
        }
        if (url.endsWith("/auth/handoff/exchange")) {
          return Promise.resolve(
            Response.json(
              {
                token: "fresh-chrome-token",
                user: { id: "1001", username: "testbot", discriminator: "0" },
              },
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("unexpected", { status: 500 }));
      },
    );

    const result = await mintHandoffToken({
      sourceToken: "safari-source-token",
      targetProfile: "chrome",
      buildNumber: 700_817,
      apiBaseUrl: "https://api.example.test/v9",
      fetchImpl: fetchMock,
    });

    expect(result.token).toBe("fresh-chrome-token");
    expect(result.user).toEqual({
      id: "1001",
      username: "testbot",
      tag: "testbot",
    });
    expect(result.properties.browser).toBe("Chrome");
    expect(result.properties.os).toBe("Linux");

    expect(requests).toHaveLength(2);
    const [createReq, exchangeReq] = requests;
    expect(createReq?.headers["Authorization"]).toBe("safari-source-token");
    expect(createReq?.headers["X-Super-Properties"]).toBeUndefined();

    expect(exchangeReq?.headers["Authorization"]).toBeUndefined();
    expect(exchangeReq?.headers["X-Super-Properties"]).toBeDefined();
    expect(exchangeReq?.body["handoff_token"]).toBe("ho-123");
    expect(exchangeReq?.body["key"]).toBe(createReq?.body["key"]);
  });

  it("throws DiscordRateLimitError with retry_after ms on 429 during exchange", async () => {
    const fetchMock = vi.fn((url: string): Promise<Response> => {
      if (url.endsWith("/auth/handoff")) {
        return Promise.resolve(
          Response.json({ handoff_token: "ho-429" }, { status: 200 }),
        );
      }
      return Promise.resolve(
        Response.json({ retry_after: 12.5, global: false }, { status: 429 }),
      );
    });

    await expect(
      mintHandoffToken({
        sourceToken: "src",
        apiBaseUrl: "https://api.example.test/v9",
        fetchImpl: fetchMock,
      }),
    ).rejects.toMatchObject({
      name: DiscordRateLimitError.name,
      status: 429,
      timeout: 12_500,
    });
  });

  it("logoutUserToken posts to /auth/logout with minimal headers", async () => {
    let seenHeaders: Record<string, string> = {};
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit): Promise<Response> => {
        seenHeaders = extractHeaders(init);
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    );

    const ok = await logoutUserToken({
      token: "sacrificial-token",
      apiBaseUrl: "https://api.example.test/v9",
      fetchImpl: fetchMock,
    });
    expect(ok).toBe(true);
    expect(seenHeaders["Authorization"]).toBe("sacrificial-token");
    expect(seenHeaders["X-Super-Properties"]).toBeUndefined();
  });
});
