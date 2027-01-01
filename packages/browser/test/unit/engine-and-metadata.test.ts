import { describe, expect, it, vi } from "vitest";
import { addNodeMetadata } from "#core/node-metadata.ts";
import {
  assertElementSemantics,
  inspectElementIsolated,
  isAllowedTransportUrl,
  matchSelectOption,
} from "#core/secret-fill-validate.ts";
import {
  approachPoint,
  humanizedClick,
  humanizedType,
  pointerPause,
  typingDelayMs,
} from "#engine/humanize.ts";

type HumanizePage = Parameters<typeof approachPoint>[0];
type HumanizeLocator = Parameters<typeof humanizedClick>[1];
type NodeMetadataResolver = Parameters<typeof addNodeMetadata>[0];
type InspectableElementHandle = Parameters<typeof inspectElementIsolated>[0];

describe("humanize helpers", () => {
  it("returns bounded typing delay and resolves pointer pause", async () => {
    const delay = typingDelayMs();
    expect(delay).toBeGreaterThanOrEqual(45);
    expect(delay).toBeLessThanOrEqual(115);
    await expect(pointerPause()).resolves.toBeUndefined();
  });

  it("approaches a point and performs humanized click and type", async () => {
    const move = vi.fn(() => Promise.resolve());
    const clickMouse = vi.fn(() => Promise.resolve());
    const page: HumanizePage = { mouse: { move, click: clickMouse } };

    await approachPoint(page, { x: 100, y: 200 });
    expect(move).toHaveBeenCalledTimes(2);
    expect(move).toHaveBeenLastCalledWith(
      100,
      200,
      expect.objectContaining({ steps: expect.any(Number) }),
    );

    const scrollIntoViewIfNeeded = vi.fn(() => Promise.resolve());
    const boundingBox = vi
      .fn<HumanizeLocator["boundingBox"]>()
      .mockResolvedValueOnce({ x: 10, y: 20, width: 100, height: 40 })
      .mockResolvedValueOnce(null);
    const clickLocator = vi.fn(() => Promise.resolve());
    const pressSequentially = vi.fn(() => Promise.resolve());
    const locator: HumanizeLocator = {
      scrollIntoViewIfNeeded,
      boundingBox,
      click: clickLocator,
      pressSequentially,
    };

    // With bounding box: moves mouse and clicks via mouse.
    await humanizedClick(page, locator, 5000);
    expect(clickMouse).toHaveBeenCalledTimes(1);
    expect(clickLocator).not.toHaveBeenCalled();

    // Without bounding box: falls back to locator.click.
    await humanizedClick(page, locator, 5000);
    expect(clickLocator).toHaveBeenCalledTimes(1);

    await humanizedType(locator, "hello", 5000);
    expect(pressSequentially).toHaveBeenCalledWith(
      "hello",
      expect.objectContaining({ timeout: 5000 }),
    );
  });
});

describe("addNodeMetadata", () => {
  it("enriches nodes with tag and frame URLs and handles lookup failures", async () => {
    const dispose = vi.fn(() => Promise.resolve());
    const adapter: NodeMetadataResolver = {
      resolveLocator: (
        _target: unknown,
        input: { readonly ref?: string; readonly selector?: string },
      ) => {
        if (input.ref === "e2") {
          return {
            elementHandle: () => Promise.reject(new Error("detached")),
          };
        }
        return {
          elementHandle: () =>
            Promise.resolve({
              evaluate: (fn: (el: { localName: string }) => string) =>
                Promise.resolve(
                  fn({ localName: input.ref === "e1" ? "iframe" : "button" }),
                ),
              ownerFrame: () =>
                Promise.resolve({ url: () => "https://example.com/page" }),
              contentFrame: () =>
                Promise.resolve(
                  input.ref === "e1"
                    ? { url: () => "https://embed.example.com/frame" }
                    : null,
                ),
              dispose,
            }),
        };
      },
    };

    const unusedTarget: Parameters<typeof addNodeMetadata>[1] = Object.assign(
      {},
    );
    const result = await addNodeMetadata(adapter, unusedTarget, [
      { ref: "e1", role: "generic", name: "frame", depth: 0 },
      { ref: "e2", role: "button", name: "gone", depth: 0 },
      { ref: "e3", role: "button", name: "save", depth: 0 },
    ]);

    expect(result).toEqual([
      {
        ref: "e1",
        role: "generic",
        name: "frame",
        depth: 0,
        tag: "iframe",
        frameUrl: "https://example.com/page",
        childFrameUrl: "https://embed.example.com/frame",
      },
      { ref: "e2", role: "button", name: "gone", depth: 0 },
      {
        ref: "e3",
        role: "button",
        name: "save",
        depth: 0,
        tag: "button",
        frameUrl: "https://example.com/page",
      },
    ]);
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});

describe("secret-fill element inspection and validation", () => {
  it("inspects a DOM-like node via inspectElementIsolated", async () => {
    const attrs: Record<string, string> = {
      autocomplete: "CC-NUMBER",
      name: "cardNumber",
      "aria-label": "Card Number",
      placeholder: "4111",
      inputmode: "NUMERIC",
    };
    const fakeForm = {
      getAttribute: (k: string) =>
        k === "method" ? "POST" : k === "action" ? "/pay" : null,
      querySelectorAll: () => [
        { getAttribute: () => "https://pay.example.com/alt" },
      ],
    };
    const fakeNode = {
      tagName: "INPUT",
      type: "TEXT",
      id: "cc-id",
      readOnly: false,
      disabled: false,
      isContentEditable: false,
      ownerDocument: { baseURI: "https://shop.example.com/checkout" },
      getAttribute: (k: string) => attrs[k] ?? null,
      form: fakeForm,
      options: [{ value: "01", textContent: " January " }],
    };

    const handle: InspectableElementHandle = {
      evaluate: (fn) => Promise.resolve(fn(fakeNode)),
    };

    const inspected = await inspectElementIsolated(handle);
    expect(inspected).toEqual({
      tagName: "input",
      inputType: "text",
      autocomplete: "cc-number",
      name: "cardNumber",
      id: "cc-id",
      ariaLabel: "Card Number",
      placeholder: "4111",
      inputMode: "numeric",
      readOnly: false,
      disabled: false,
      contentEditable: false,
      formMethod: "post",
      formAction: "https://shop.example.com/pay",
      formSubmitActions: ["https://pay.example.com/alt"],
      selectOptions: [{ value: "01", text: "January" }],
    });

    // Valid card input passes semantic validation.
    expect(() =>
      assertElementSemantics({
        field: "number",
        element: inspected,
        topUrl: "https://shop.example.com/checkout",
        frameUrl: "https://shop.example.com/checkout",
        allowInsecureLocalhost: false,
      }),
    ).not.toThrow();
  });

  it("enforces transport URLs, element safety, and select matching", () => {
    expect(isAllowedTransportUrl("https://example.com", false)).toBe(true);
    expect(isAllowedTransportUrl("http://127.0.0.1:8080", true)).toBe(true);
    expect(isAllowedTransportUrl("http://127.0.0.1:8080", false)).toBe(false);
    expect(isAllowedTransportUrl("not-a-url", true)).toBe(false);

    const monthOpts = [
      { value: "01", text: "01 - January" },
      { value: "09", text: "September" },
    ];
    expect(matchSelectOption("expiry_month", "1", monthOpts)).toBe("01");
    expect(matchSelectOption("expiry_month", "9", monthOpts)).toBe("09");
    expect(matchSelectOption("expiry_month", "13", monthOpts)).toBeNull();

    const yearOpts = [
      { value: "2028", text: "2028" },
      { value: "29", text: "29" },
    ];
    expect(matchSelectOption("expiry_year_2", "28", yearOpts)).toBe("2028");
    expect(matchSelectOption("expiry_year_4", "2029", yearOpts)).toBe("29");
    expect(matchSelectOption("expiry_year_4", "2099", yearOpts)).toBeNull();
  });
});
