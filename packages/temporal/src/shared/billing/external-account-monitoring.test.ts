import { describe, expect, test } from "vitest";
import {
  fetchAirVpnUserInfo,
  fetchAntiCaptchaBalance,
} from "./external-account-monitoring.ts";

describe("fetchAntiCaptchaBalance", () => {
  test("parses a successful getBalance response", async () => {
    let seenUrl = "";
    let seenMethod = "";
    let seenBody = "";
    const snapshot = await fetchAntiCaptchaBalance({
      apiKey: "test-anti-captcha-key",
      fetchImpl: async (url, init) => {
        seenUrl =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        seenMethod = init?.method ?? "";
        seenBody = typeof init?.body === "string" ? init.body : "";
        return Response.json({ errorId: 0, balance: 12.345 });
      },
    });
    expect(seenUrl).toBe("https://api.anti-captcha.com/getBalance");
    expect(seenMethod).toBe("POST");
    expect(JSON.parse(seenBody)).toEqual({
      clientKey: "test-anti-captcha-key",
    });
    expect(snapshot).toEqual({ balanceUsd: 12.345 });
  });

  test("throws on non-zero errorId", async () => {
    await expect(
      fetchAntiCaptchaBalance({
        apiKey: "bad-key",
        fetchImpl: async () =>
          Response.json({
            errorId: 1,
            errorCode: "ERROR_KEY_DOES_NOT_EXIST",
            errorDescription: "Key not found",
          }),
      }),
    ).rejects.toThrow("ERROR_KEY_DOES_NOT_EXIST");
  });

  test("throws on non-2xx HTTP status", async () => {
    await expect(
      fetchAntiCaptchaBalance({
        apiKey: "key",
        fetchImpl: async () => new Response("upstream error", { status: 503 }),
      }),
    ).rejects.toThrow("Anti-Captcha getBalance HTTP 503");
  });
});

describe("fetchAirVpnUserInfo", () => {
  test("sends API-KEY header and parses premium subscription expiration", async () => {
    let seenUrl = "";
    let seenHeader: string | null = null;
    const snapshot = await fetchAirVpnUserInfo({
      apiKey: "test-airvpn-key",
      fetchImpl: async (url, init) => {
        seenUrl =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        seenHeader = new Headers(init?.headers).get("API-KEY");
        return Response.json({
          result: "ok",
          user: {
            login: "jerred",
            premium: true,
            expiration_unix: 1_800_000_000,
            expiration_days: 42,
            expiration_date: "2027-01-15 08:00:00",
          },
        });
      },
    });
    expect(seenUrl).toBe("https://airvpn.org/api/userinfo/?format=json");
    expect(seenHeader).toBe("test-airvpn-key");
    expect(snapshot).toEqual({
      premium: true,
      expirationUnixSeconds: 1_800_000_000,
      expirationDays: 42,
      expirationDate: "2027-01-15 08:00:00",
    });
  });

  test("throws when AirVPN returns non-ok result", async () => {
    await expect(
      fetchAirVpnUserInfo({
        apiKey: "bad-key",
        fetchImpl: async () => Response.json({ result: "error" }),
      }),
    ).rejects.toThrow("AirVPN userinfo failed: result=error");
  });

  test("throws on non-2xx HTTP status", async () => {
    await expect(
      fetchAirVpnUserInfo({
        apiKey: "key",
        fetchImpl: async () => new Response("forbidden", { status: 403 }),
      }),
    ).rejects.toThrow("AirVPN userinfo HTTP 403");
  });
});
