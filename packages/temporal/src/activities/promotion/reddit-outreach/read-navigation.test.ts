import { describe, expect, it, vi } from "vitest";
import { PromotionBrowserHttpError } from "#activities/promotion/access/browser-http-error.ts";
import { openRedditRead } from "./read-navigation.ts";

const url = "https://old.reddit.com/r/MinecraftServer/new/";
const body = JSON.stringify({
  error: "could not resolve navigation host",
  code: "error",
});
const signal = new AbortController().signal;
const resolverFailure = () =>
  new PromotionBrowserHttpError("/instances/owned/tabs/open", 403, body);

describe("outreach read navigation", () => {
  it.each(["/instances/owned/tabs/open", "/tabs/owned/navigate"])(
    "reopens the identical validated destination once after %s resolver rejection",
    async (path) => {
      const open = vi
        .fn()
        .mockRejectedValueOnce(new PromotionBrowserHttpError(path, 403, body))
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
    new PromotionBrowserHttpError("/tabs/owned/navigate", 429, body),
    new PromotionBrowserHttpError("/tabs/owned/action", 403, body),
    new PromotionBrowserHttpError("/tabs/owned/snapshot", 403, body),
    new PromotionBrowserHttpError("/tabs/owned/navigate", 403, "Forbidden"),
    new PromotionBrowserHttpError(
      "/tabs/owned/navigate",
      403,
      JSON.stringify({
        error: "navigation target resolves to blocked private/internal IP",
        code: "error",
      }),
    ),
    new PromotionBrowserHttpError(
      "/tabs/owned/navigate",
      403,
      JSON.stringify({
        error: "challenge required",
        code: "error",
      }),
    ),
    new Error("Reddit account mismatch"),
    new Error("Uncertain submission receipt"),
    new Error("could not resolve navigation host"),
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
