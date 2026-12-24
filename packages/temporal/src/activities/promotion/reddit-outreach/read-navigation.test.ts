import { describe, expect, it, vi } from "vitest";
import { PromotionBrowserHttpError } from "#activities/promotion/access/browser-http-error.ts";
import { openRedditRead } from "./read-navigation.ts";

const url = "https://old.reddit.com/r/MinecraftServer/new/";
const navigationFailure = (netError: string, requestSent: unknown) =>
  JSON.stringify({
    error: `page.goto: net::${netError}`,
    code: "navigation_failed",
    retryable: requestSent === false,
    details: { netError, requestSent },
  });
const body = navigationFailure("ERR_NAME_NOT_RESOLVED", false);
const signal = new AbortController().signal;
const resolverFailure = () =>
  new PromotionBrowserHttpError("/v1/tabs/open", 500, body);

describe("outreach read navigation", () => {
  it.each(["/v1/tabs/open", "/v1/tabs/owned/navigate"])(
    "reopens the identical validated destination once after %s resolver rejection",
    async (path) => {
      const open = vi
        .fn()
        .mockRejectedValueOnce(new PromotionBrowserHttpError(path, 500, body))
        .mockResolvedValueOnce({ url });
      await openRedditRead({ open }, url, signal);
      expect(open.mock.calls).toEqual([[url], [url]]);
    },
  );

  it("propagates a second resolver rejection without a third request", async () => {
    const failure = resolverFailure();
    const open = vi.fn().mockRejectedValue(failure);
    await expect(openRedditRead({ open }, url, signal)).rejects.toBe(failure);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each([
    new PromotionBrowserHttpError("/v1/tabs/owned/action", 500, body),
    new PromotionBrowserHttpError("/v1/tabs/owned/snapshot", 500, body),
    new PromotionBrowserHttpError("/v1/tabs/owned/navigate", 403, "Forbidden"),
    new PromotionBrowserHttpError(
      "/v1/tabs/owned/navigate",
      500,
      navigationFailure("ERR_NAME_NOT_RESOLVED", "unknown"),
    ),
    new PromotionBrowserHttpError(
      "/v1/tabs/owned/navigate",
      500,
      navigationFailure("ERR_CONNECTION_RESET", "unknown"),
    ),
    new PromotionBrowserHttpError(
      "/v1/tabs/owned/navigate",
      403,
      JSON.stringify({
        error: "Navigation to this address is not allowed",
        code: "forbidden",
        retryable: false,
      }),
    ),
    new Error("Reddit account mismatch"),
    new Error("Uncertain submission receipt"),
    new Error("net::ERR_NAME_NOT_RESOLVED"),
  ])(
    "does not retry other refusal or uncertain states: %s",
    async (failure) => {
      const open = vi.fn().mockRejectedValue(failure);
      await expect(openRedditRead({ open }, url, signal)).rejects.toBe(failure);
      expect(open).toHaveBeenCalledTimes(1);
    },
  );

  it("honors cancellation before the retry", async () => {
    const controller = new AbortController();
    const reason = new Error("owner canceled");
    const open = vi.fn().mockImplementation(() => {
      controller.abort(reason);
      throw resolverFailure();
    });
    await expect(openRedditRead({ open }, url, controller.signal)).rejects.toBe(
      reason,
    );
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("retains the page budget guard on the second open", async () => {
    const exhausted = new Error("Reddit page-open budget reached");
    const open = vi
      .fn()
      .mockRejectedValueOnce(resolverFailure())
      .mockRejectedValueOnce(exhausted);
    await expect(openRedditRead({ open }, url, signal)).rejects.toBe(exhausted);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
