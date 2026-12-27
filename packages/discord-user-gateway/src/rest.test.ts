import { describe, expect, it, vi } from "vitest";
import { DiscordUserGatewayClient } from "./index.ts";
import {
  GATEWAY_OPCODES,
  WS_READY_STATE_OPEN,
  type GatewaySocketLike,
} from "./protocol.ts";
import { DiscordRestError, postStreamPreview } from "./rest.ts";

describe("postStreamPreview", () => {
  it("POSTs the base64 data URL to the encoded v9 stream preview endpoint", async () => {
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
    expect(fetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v9/streams/guild%3A111%3A222%3A333/preview",
      {
        method: "POST",
        headers: {
          Authorization: "my-secret-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          thumbnail: "data:image/jpeg;base64,AAAA",
        }),
      },
    );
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
      fetchImpl: fetchMock,
      createWebSocket: (): GatewaySocketLike => socket,
    });

    await expect(
      client.postStreamPreview("guild:1:2:3", "data:image/jpeg;base64,AAAA"),
    ).rejects.toThrow("not logged in");

    const loginPromise = client.login("active-token");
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
    expect(fetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v9/streams/guild%3A1%3A2%3A3/preview",
      expect.objectContaining({
        headers: {
          Authorization: "active-token",
          "Content-Type": "application/json",
        },
      }),
    );

    client.destroy();
  });
});
