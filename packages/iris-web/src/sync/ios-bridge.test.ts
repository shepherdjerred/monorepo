import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changePush,
  isIrisApp,
  observeAppNavigation,
  pushStatus,
  scanDocument,
  supportsNativeAction,
  triggerHaptic,
} from "#src/sync/ios-bridge.ts";

function installBridge() {
  const events = new EventTarget();
  const postMessage = vi.fn<(body: unknown) => Promise<unknown>>();
  postMessage.mockResolvedValue(true);
  vi.stubGlobal("top", globalThis);
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("location", { search: "?irisApproval=1" });
  vi.stubGlobal("webkit", { messageHandlers: { iris: { postMessage } } });
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
  return { postMessage, events };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Iris iPhone bridge", () => {
  it("leaves browsers and subframes alone", () => {
    expect(isIrisApp()).toBe(false);
    const { postMessage } = installBridge();
    vi.stubGlobal("top", {});
    expect(isIrisApp()).toBe(false);
    observeAppNavigation(vi.fn(), "home");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("opens the approval the app sent to Safari, and only when there is one", () => {
    const navigate = vi.fn();
    vi.stubGlobal("location", { search: "" });
    observeAppNavigation(navigate, "home");
    expect(navigate).not.toHaveBeenCalled();
    vi.stubGlobal("location", {
      search: "?irisApproval=1&irisApprovalId=task-123",
    });
    observeAppNavigation(navigate, "home");
    expect(navigate).toHaveBeenCalledExactlyOnceWith("home", true, true, {
      approvalId: "task-123",
    });
  });

  it("routes valid taps, consumes cold approvals, and detaches when unmounted", () => {
    const { postMessage, events } = installBridge();
    const navigate = vi.fn();
    const stop = observeAppNavigation(navigate, "home");
    expect(postMessage).toHaveBeenCalledWith({ version: 1, type: "ready" });
    expect(navigate).toHaveBeenCalledWith("home", true, true);
    function tap(sessionId: string, kind: string) {
      events.dispatchEvent(
        new CustomEvent("iris:navigate", { detail: { sessionId, kind } }),
      );
    }
    tap("topic-123", "done");
    expect(navigate).toHaveBeenLastCalledWith("topic-123", false, false);
    tap("topic-456", "approval");
    expect(navigate).toHaveBeenLastCalledWith("topic-456", true, false);
    tap("topic-../../elsewhere", "plan");
    tap("new", "approval");
    tap("home", "unknown");
    stop?.();
    tap("home", "test");
    expect(navigate).toHaveBeenCalledTimes(3);
  });

  it("validates permission results and propagates failed commands", async () => {
    const { postMessage } = installBridge();
    const status = { permission: "authorized", enabled: true };
    postMessage.mockResolvedValueOnce(status);
    await expect(changePush("enablePush")).resolves.toEqual(status);
    expect(postMessage).toHaveBeenCalledWith({
      version: 1,
      type: "enablePush",
    });
    postMessage.mockResolvedValueOnce({
      permission: "unrecognized",
      enabled: true,
    });
    await expect(pushStatus()).rejects.toThrow();
    postMessage.mockResolvedValueOnce(false);
    await expect(changePush("openSettings")).rejects.toThrow();
    postMessage.mockRejectedValueOnce(new Error("Offline"));
    await expect(changePush("testPush")).rejects.toThrow("Offline");
  });

  it("targets the exact approval and handles stale cold links", () => {
    const { events } = installBridge();
    vi.stubGlobal("location", {
      search: "?irisApproval=1&irisApprovalId=approval-123",
    });
    const navigate = vi.fn();
    const stop = observeAppNavigation(navigate, "home");
    expect(navigate).toHaveBeenLastCalledWith("home", true, true, {
      approvalId: "approval-123",
    });
    events.dispatchEvent(
      new CustomEvent("iris:navigate", {
        detail: {
          sessionId: "topic-2",
          kind: "approval",
          approvalResolved: true,
        },
      }),
    );
    expect(navigate).toHaveBeenLastCalledWith("topic-2", false, false, {
      resolved: true,
    });
    stop?.();
  });

  it("omits unsupported native actions and only accepts valid staged scans", async () => {
    const { postMessage } = installBridge();
    postMessage.mockRejectedValueOnce(new Error("Unknown command"));
    await expect(supportsNativeAction("canScanDocument")).resolves.toBe(false);
    const attachment = {
      blobRef: "attachments/scan.pdf",
      name: "Scan.pdf",
      mediaType: "application/pdf",
      sizeBytes: 12,
    };
    postMessage.mockResolvedValueOnce(attachment);
    await expect(scanDocument("home")).resolves.toEqual(attachment);
    postMessage.mockResolvedValueOnce(null);
    await expect(scanDocument("home")).resolves.toBeNull();
    await expect(scanDocument("home")).rejects.toThrow();
  });

  it("sends a single impact and respects reduced motion", () => {
    const { postMessage } = installBridge();
    triggerHaptic("medium");
    expect(postMessage).toHaveBeenCalledWith({
      version: 1,
      type: "haptic",
      kind: "medium",
    });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    triggerHaptic("light");
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
