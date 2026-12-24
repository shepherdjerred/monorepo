import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  installChallengeCapture,
  readChallenge,
  applyCloudflareChallenge,
} from "./challenge-scripts.ts";

describe("Cloudflare challenge bridge", () => {
  it("captures render parameters and forwards the original render unchanged", () => {
    const render = vi.fn().mockReturnValue("widget-id"),
      callback = vi.fn();
    const context: {
      window: { turnstile?: { render: typeof render } };
      document: { querySelector: () => null };
    } = { window: {}, document: { querySelector: () => null } };
    runInNewContext(installChallengeCapture, { ...context, crypto });
    context.window.turnstile = { render };
    const options = {
      sitekey: "fixture-key",
      action: "managed",
      cData: "fixture-data",
      chlPageData: "fixture-page",
      callback,
    };
    const api = context.window.turnstile;
    expect(api.render("#challenge", options)).toBe("widget-id");
    expect(render).toHaveBeenCalledWith("#challenge", options);
    expect(runInNewContext(readChallenge, context)).toEqual({
      type: "TurnstileTaskProxyless",
      websiteKey: "fixture-key",
      action: "managed",
      cData: "fixture-data",
      chlPageData: "fixture-page",
    });
  });
  it.each([
    ["Performing security verification", {}, null, true],
    ["Just a moment...", {}, {}, false],
    ["Just a moment...", undefined, null, false],
    ["Submit a server", {}, null, false],
  ])(
    "applies a token only on an interstitial without a login or publication form: %s",
    (title, options, field, applies) => {
      const callback = vi.fn();
      const context = {
        window: {
          __stormCaptchaCapture: {
            challenge: { chlPageData: "fixture-page" },
            callback,
          },
          _cf_chl_opt: options,
        },
        document: { title, querySelector: () => field },
      };
      const apply = () =>
        runInNewContext(
          applyCloudflareChallenge("fixture"),
          context,
        ) as unknown;
      if (applies) expect(apply()).toBe(true);
      else expect(apply).toThrow("unavailable");
      expect(callback).toHaveBeenCalledTimes(applies ? 1 : 0);
    },
  );
  it("leaves a widget's own frame alone", () => {
    const window = { top: {}, self: {} };
    expect(runInNewContext(installChallengeCapture, { window, crypto })).toBe(
      false,
    );
    expect(window).toEqual({ top: {}, self: {} });
  });
  it("runs a captured interstitial callback once and refuses promotion forms", () => {
    const callback = vi.fn();
    const state = { challenge: { chlPageData: "fixture-page" }, callback };
    const context = {
      window: { __stormCaptchaCapture: state, _cf_chl_opt: {} },
      document: { title: "Just a moment...", querySelector: () => null },
    };
    runInNewContext(applyCloudflareChallenge('fixture";bad()'), context);
    expect(callback).toHaveBeenCalledExactlyOnceWith('fixture";bad()');
    expect(() =>
      runInNewContext(applyCloudflareChallenge("again"), context),
    ).toThrow("unavailable");
    const formContext = {
      ...context,
      window: {
        ...context.window,
        __stormCaptchaCapture: {
          challenge: { chlPageData: "fixture-page" },
          callback,
        },
      },
      document: { title: "Post an ad", querySelector: () => ({}) },
    };
    expect(() =>
      runInNewContext(applyCloudflareChallenge("answer"), formContext),
    ).toThrow("unavailable");
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
