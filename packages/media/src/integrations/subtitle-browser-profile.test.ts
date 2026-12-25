import { describe, expect, it, vi } from "vitest";
import type { FetchTransport } from "./http.ts";
import { SubtitleBrowser } from "./browser-subtitles.ts";
import { SubtitleBrowserCredentialSchema } from "./subtitle-browser-profile.ts";

const connection = { baseUrl: "http://browser.local", token: "fixture" };
const saved = { ...connection, profileName: "subhd" };
const credential = SubtitleBrowserCredentialSchema.parse(saved);
const startPath = "/v1/profiles/subhd/start";
const openPath = "/v1/tabs/open";

describe("SubHD browser credential", () => {
  it("accepts a profile name, with or without the stored protocol marker", () => {
    const stored = { ...saved, protocol: "first-party" };
    expect(credential).toEqual(stored);
    expect(SubtitleBrowserCredentialSchema.parse(stored)).toEqual(stored);
  });

  it.each([
    { ...connection, instanceId: "inst-current" },
    { ...connection, profileId: "prof_a123b456" },
    { ...saved, instanceId: "inst-current" },
    { ...saved, profileName: "../other" },
    connection,
  ])("rejects a retired or malformed credential %#", (value) => {
    expect(SubtitleBrowserCredentialSchema.safeParse(value).success).toBe(
      false,
    );
  });
});

describe("SubHD browser profile", () => {
  it("starts the configured profile, journals, opens in that session, and closes", async () => {
    const calls: string[] = [];
    const transport: FetchTransport = async (url, init) => {
      calls.push(`${init.method ?? "GET"} ${url.pathname}`);
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer fixture",
      );
      if (url.pathname === startPath) {
        expect(init.body).toBe(
          JSON.stringify({ headed: false, extensions: true }),
        );
        return Response.json({ id: "sess_1" });
      }
      if (url.pathname === openPath) {
        expect(init.body).toBe(
          JSON.stringify({
            sessionId: "sess_1",
            url: "https://subhd.tv/a/abc123",
          }),
        );
        return Response.json({ id: "tab_1", tabId: "tab_1" });
      }
      return Response.json({ closed: true });
    };
    const browser = new SubtitleBrowser(credential, transport);
    const tabId = await browser.openSubhd("abc123", undefined, async () => {
      calls.push("journal");
    });
    expect(tabId).toBe("tab_1");
    await browser.close(tabId);
    expect(calls).toEqual([
      `POST ${startPath}`,
      "journal",
      `POST ${openPath}`,
      "POST /v1/tabs/tab_1/close",
    ]);
  });

  it.each<[string, FetchTransport, string]>([
    [
      "conflict",
      async () => new Response(null, { status: 409 }),
      "outcome-unknown",
    ],
    [
      "lost response",
      async () => {
        throw new Error("fixture transport dropped the response");
      },
      "outcome-unknown",
    ],
    [
      "session without an id",
      async () => Response.json({ name: "subhd" }),
      "invalid-response",
    ],
  ])(
    "stops on a %s without repeating the start, journaling, or opening a tab",
    async (_outcome, respond, kind) => {
      const beforeOpen = vi.fn(async () => {
        /* The fixture observes the journal callback. */
      });
      const transport = vi.fn(respond);
      const browser = new SubtitleBrowser(credential, transport);
      await expect(
        browser.openSubhd("abc", undefined, beforeOpen),
      ).rejects.toMatchObject({ kind });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(beforeOpen).not.toHaveBeenCalled();
    },
  );

  it.each([200, 404])(
    "closes a tab without starting a profile when the service answers %i",
    async (status) => {
      const transport = vi.fn(async (url: URL, init: RequestInit) => {
        expect(url.pathname).toBe("/v1/tabs/owned-tab/close");
        expect(init.method).toBe("POST");
        return Response.json({}, { status });
      });
      await new SubtitleBrowser(credential, transport).close("owned-tab");
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );
});
