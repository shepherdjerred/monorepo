import { describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "./index.ts";
import {
  DEFAULT_GATEWAY_URL,
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "./protocol.ts";
import {
  DiscordRateLimitError,
  DiscordRestError,
  discordRestRequest,
  fetchGatewayUrl,
  postStreamPreview,
} from "./rest.ts";

describe("Discord REST client & postStreamPreview", () => {
  it("POSTs the base64 data URL with X-Super-Properties and browser headers", async () => {
    const fetchMock = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> =>
        Promise.resolve(new Response(null, { status: 204 })),
    );

    await postStreamPreview({
      token: "my-secret-token",
      streamKey: "guild:111:222:333",
      thumbnailDataUrl: "data:image/jpeg;base64,AAAA",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://discord.com/api/v9/streams/guild%3A111%3A222%3A333/preview",
    );
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(
      JSON.stringify({ thumbnail: "data:image/jpeg;base64,AAAA" }),
    );
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("my-secret-token");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Origin")).toBe("https://discord.com");
    expect(headers.get("Referer")).toBe("https://discord.com/channels/@me");
    expect(headers.get("X-Super-Properties")).toMatch(/^[a-z0-9+/]+=*$/i);
    expect(headers.get("User-Agent")).toContain("Chrome/");
  });

  it("respects custom apiBaseUrl and strips trailing slashes", async () => {
    const fetchMock = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> =>
        Promise.resolve(new Response(null, { status: 200 })),
    );

    await postStreamPreview({
      token: "tok",
      streamKey: "call:10:20",
      thumbnailDataUrl: "data:image/jpeg;base64,BBBB",
      apiBaseUrl: "https://example.test/api/v9///",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/api/v9/streams/call%3A10%3A20/preview",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("throws DiscordRestError with status and body on non-2xx responses", async () => {
    const fetchMock = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> =>
        Promise.resolve(
          new Response('{"message":"Unauthorized"}', { status: 401 }),
        ),
    );

    let caught: unknown;
    try {
      await postStreamPreview({
        token: "bad-tok",
        streamKey: "guild:1:2:3",
        thumbnailDataUrl: "data:image/jpeg;base64,CCCC",
        fetchImpl: fetchMock,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DiscordRestError);
    if (caught instanceof DiscordRestError) {
      expect(caught.status).toBe(401);
      expect(caught.responseBody).toBe('{"message":"Unauthorized"}');
    }
  });

  it("throws DiscordRateLimitError on HTTP 429 with retry_after metadata", async () => {
    const fetchMock = vi.fn((): Promise<Response> =>
      Promise.resolve(
        Response.json(
          { retry_after: 1.5, global: false },
          {
            status: 429,
            headers: { "x-ratelimit-limit": "5" },
          },
        ),
      ),
    );

    let caught: unknown;
    try {
      await discordRestRequest({
        path: "/channels/123/messages",
        method: "POST",
        token: "tok",
        body: { content: "hi" },
        fetchImpl: fetchMock,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DiscordRateLimitError);
    if (caught instanceof DiscordRateLimitError) {
      expect(caught.status).toBe(429);
      expect(caught.timeout).toBe(1500);
      expect(caught.limit).toBe(5);
      expect(caught.global).toBe(false);
      expect(caught.method).toBe("POST");
      expect(caught.path).toBe("/channels/123/messages");
    }
  });

  it("fetchGatewayUrl returns normalized v9 JSON gateway URL", async () => {
    const fetchMock = vi.fn((): Promise<Response> =>
      Promise.resolve(Response.json({ url: "wss://gateway-edge.discord.gg" })),
    );

    const url = await fetchGatewayUrl({
      token: "tok",
      fetchImpl: fetchMock,
    });
    expect(url).toBe("wss://gateway-edge.discord.gg/?v=9&encoding=json");
  });

  it("DiscordUserGatewayClient.postStreamPreview requires login and delegates with active token", async () => {
    const fetchMock = vi.fn(
      (_input: string, _init?: RequestInit): Promise<Response> =>
        Promise.resolve(new Response(null, { status: 204 })),
    );
    const socket = Object.assign(new EventTarget(), {
      readyState: WS_READY_STATE_OPEN,
      send: vi.fn(),
      close: vi.fn(),
    });
    const client = new DiscordUserGatewayClient({
      gatewayUrl: DEFAULT_GATEWAY_URL,
      resolveBuildNumber: () => Promise.resolve(700_817),
      fetchImpl: fetchMock,
      createWebSocket: (): GatewaySocketLike => socket,
    });

    await expect(
      client.postStreamPreview("guild:1:2:3", "data:image/jpeg;base64,AAAA"),
    ).rejects.toThrow("not logged in");

    const loginPromise = client.login("active-token");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          op: GATEWAY_OPCODES.HELLO,
          d: { heartbeat_interval: 1000 },
        }),
      }),
    );
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          op: GATEWAY_OPCODES.DISPATCH,
          s: 1,
          t: "READY",
          d: {
            user: { id: "u1", username: "bot" },
            session_id: "s1",
            guilds: [],
          },
        }),
      }),
    );
    await loginPromise;

    await client.postStreamPreview(
      "guild:1:2:3",
      "data:image/jpeg;base64,ZZZZ",
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://discord.com/api/v9/streams/guild%3A1%3A2%3A3/preview",
    );
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("active-token");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("X-Super-Properties")).toMatch(/^[a-z0-9+/]+=*$/i);

    client.destroy();
  });
});
