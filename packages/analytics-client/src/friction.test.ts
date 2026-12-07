import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachFrictionListeners,
  createRageClickDetector,
  extractSafeElementInfo,
  type FrictionDocumentLike,
  type FrictionElementInfo,
  type FrictionElementLike,
  type FrictionEventName,
  type FrictionWindowLike,
  isInteractiveElement,
} from "./friction.ts";
import { buildDataset } from "./test-browser-env.ts";

type MockElement = FrictionElementLike & {
  textContent: string;
  innerText: string;
  href: string;
  title: string;
  value: string;
  attributes: Record<string, string>;
};

function createMockElement(options: {
  tagName: string;
  attributes?: Record<string, string>;
  parent?: MockElement | null;
  sensitiveText?: string;
}): MockElement {
  const attrs = options.attributes ?? {};
  const parent = options.parent ?? null;
  const element: MockElement = {
    tagName: options.tagName.toUpperCase(),
    parentElement: parent,
    dataset: buildDataset(attrs),
    textContent: options.sensitiveText ?? "Secret Player Name",
    innerText: options.sensitiveText ?? "Secret Player Name",
    href: "https://example.com/private?token=secret",
    title: "Secret Tooltip Title",
    value: "secret-form-value",
    attributes: attrs,
    getAttribute(name: string): string | null {
      return Object.hasOwn(attrs, name) ? (attrs[name] ?? null) : null;
    },
    closest(selector: string): FrictionElementLike | null {
      if (selector !== "[data-track]") {
        return null;
      }
      let current: FrictionElementLike | null = element;
      while (current !== null) {
        if (current.dataset?.["track"] !== undefined) {
          return current;
        }
        current = current.parentElement;
      }
      return null;
    },
  };
  return element;
}

function createFakeDom(initialHref = "https://example.com/home") {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  let href = initialHref;
  let selectionText = "";
  const mutationCallbacks = new Set<() => void>();
  let disconnectedCount = 0;

  const fakeDoc: FrictionDocumentLike = {
    body: {},
    documentElement: {},
    addEventListener(type, listener): void {
      const set = listeners.get(type) ?? new Set<(event: Event) => void>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener): void {
      listeners.get(type)?.delete(listener);
    },
  };

  const fakeWin: FrictionWindowLike = {
    location: {
      get href(): string {
        return href;
      },
    },
    getSelection: () => ({
      toString: () => selectionText,
    }),
  };

  const targetMap = new WeakMap<EventTarget, MockElement>();

  function dispatchClick(
    element: MockElement,
    clientX = 100,
    clientY = 100,
  ): void {
    const fakeTarget = new EventTarget();
    targetMap.set(fakeTarget, element);
    const event = new Event("click");
    Object.defineProperties(event, {
      target: { value: fakeTarget },
      clientX: { value: clientX },
      clientY: { value: clientY },
    });
    const clickListeners = listeners.get("click");
    if (clickListeners !== undefined) {
      for (const listener of clickListeners) {
        listener(event);
      }
    }
  }

  function dispatchSelectionChange(nextSelection: string): void {
    selectionText = nextSelection;
    const event = new Event("selectionchange");
    const selectionListeners = listeners.get("selectionchange");
    if (selectionListeners !== undefined) {
      for (const listener of selectionListeners) {
        listener(event);
      }
    }
  }

  function observeMutations(onMutation: () => void): () => void {
    mutationCallbacks.add(onMutation);
    return () => {
      if (mutationCallbacks.delete(onMutation)) {
        disconnectedCount += 1;
      }
    };
  }

  function triggerMutation(): void {
    for (const cb of mutationCallbacks) {
      cb();
    }
  }

  return {
    fakeDoc,
    fakeWin,
    observeMutations,
    resolveTarget: (target: EventTarget | null): FrictionElementLike | null =>
      target === null ? null : (targetMap.get(target) ?? null),
    dispatchClick,
    dispatchSelectionChange,
    triggerMutation,
    setHref: (next: string) => {
      href = next;
    },
    getDisconnectedCount: () => disconnectedCount,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("extractSafeElementInfo privacy invariant", () => {
  it("emits ONLY tag, role, and data-track and never leaks sensitive attributes or text", () => {
    const wrapper = createMockElement({
      tagName: "section",
      attributes: {
        "data-track": "hero-card",
        "aria-label": "Private User Section",
        title: "Sensitive Wrapper Title",
      },
    });
    const child = createMockElement({
      tagName: "div",
      parent: wrapper,
      attributes: {
        role: "region",
        href: "https://example.com/user/secret-id",
        title: "Secret Title",
        "aria-label": "Secret Label",
        value: "Secret Input Value",
        id: "user-12345",
        class: "secret-class",
      },
      sensitiveText: "Alice Secret Discord Display Name",
    });

    const info = extractSafeElementInfo(child);
    expect(info).toEqual({
      tag: "div",
      role: "region",
      track_id: "hero-card",
    });
    expect(Object.keys(info).sort((a, b) => a.localeCompare(b))).toEqual([
      "role",
      "tag",
      "track_id",
    ]);

    const serialized = JSON.stringify(info);
    expect(serialized).not.toContain("Alice");
    expect(serialized).not.toContain("Secret");
    expect(serialized).not.toContain("example.com");
    expect(serialized).not.toContain("user-12345");
  });

  it("omits role and track_id when absent", () => {
    const plain = createMockElement({ tagName: "p" });
    expect(extractSafeElementInfo(plain)).toEqual({ tag: "p" });
  });
});

describe("isInteractiveElement", () => {
  it("recognizes interactive tags, ARIA roles, contenteditable, and interactive ancestors", () => {
    for (const tag of [
      "a",
      "button",
      "input",
      "select",
      "textarea",
      "label",
      "summary",
    ]) {
      expect(isInteractiveElement(createMockElement({ tagName: tag }))).toBe(
        true,
      );
    }

    expect(
      isInteractiveElement(
        createMockElement({ tagName: "div", attributes: { role: "button" } }),
      ),
    ).toBe(true);
    expect(
      isInteractiveElement(
        createMockElement({ tagName: "span", attributes: { role: "link" } }),
      ),
    ).toBe(true);
    expect(
      isInteractiveElement(
        createMockElement({
          tagName: "div",
          attributes: { contenteditable: "true" },
        }),
      ),
    ).toBe(true);
    expect(
      isInteractiveElement(
        createMockElement({
          tagName: "div",
          attributes: { contenteditable: "" },
        }),
      ),
    ).toBe(true);
    expect(
      isInteractiveElement(
        createMockElement({
          tagName: "div",
          attributes: { contenteditable: "false" },
        }),
      ),
    ).toBe(false);

    const button = createMockElement({ tagName: "button" });
    const innerSpan = createMockElement({ tagName: "span", parent: button });
    expect(isInteractiveElement(innerSpan)).toBe(true);

    expect(isInteractiveElement(createMockElement({ tagName: "div" }))).toBe(
      false,
    );
  });
});

describe("createRageClickDetector", () => {
  it("triggers on >=3 clicks within 1000ms and 30px on the same element", () => {
    const detector = createRageClickDetector();
    const el = createMockElement({ tagName: "button" });

    expect(detector.recordClick(el, 100, 100, 1000)).toBe(false);
    expect(detector.recordClick(el, 110, 110, 1300)).toBe(false);
    expect(detector.recordClick(el, 115, 115, 1600)).toBe(true);
    expect(detector.recordClick(el, 115, 115, 1700)).toBe(false);
  });

  it("ignores clicks outside time window, outside 30px radius, or on different elements", () => {
    const detector = createRageClickDetector();
    const elA = createMockElement({ tagName: "button" });
    const elB = createMockElement({ tagName: "button" });

    expect(detector.recordClick(elA, 0, 0, 1000)).toBe(false);
    expect(detector.recordClick(elA, 0, 0, 1500)).toBe(false);
    expect(detector.recordClick(elA, 0, 0, 2200)).toBe(false);

    detector.reset();
    expect(detector.recordClick(elA, 0, 0, 1000)).toBe(false);
    expect(detector.recordClick(elA, 50, 0, 1100)).toBe(false);
    expect(detector.recordClick(elA, 100, 0, 1200)).toBe(false);

    detector.reset();
    expect(detector.recordClick(elA, 10, 10, 1000)).toBe(false);
    expect(detector.recordClick(elB, 10, 10, 1100)).toBe(false);
    expect(detector.recordClick(elA, 10, 10, 1200)).toBe(false);
  });
});

function setupFrictionHarness(now?: () => number): {
  dom: ReturnType<typeof createFakeDom>;
  events: { name: FrictionEventName; props: FrictionElementInfo }[];
  detach: () => void;
} {
  vi.useFakeTimers();
  const dom = createFakeDom();
  const events: { name: FrictionEventName; props: FrictionElementInfo }[] = [];
  const detach = attachFrictionListeners(
    (name, props) => {
      events.push({ name, props });
    },
    {
      document: dom.fakeDoc,
      window: dom.fakeWin,
      observeMutations: dom.observeMutations,
      resolveTarget: dom.resolveTarget,
      ...(now === undefined ? {} : { now }),
    },
  );
  return { dom, events, detach };
}

describe("attachFrictionListeners", () => {
  it("emits $rageclick and $dead_click with strictly safe properties", () => {
    let clock = 10_000;
    const { dom, events, detach } = setupFrictionHarness(() => clock);

    const div = createMockElement({
      tagName: "div",
      attributes: {
        "data-track": "pricing-badge",
        "aria-label": "Secret Pricing Text",
      },
    });

    dom.dispatchClick(div, 50, 50);
    clock += 100;
    dom.dispatchClick(div, 55, 52);
    clock += 100;
    dom.dispatchClick(div, 58, 54);

    expect(events).toEqual([
      {
        name: "$rageclick",
        props: { tag: "div", track_id: "pricing-badge" },
      },
    ]);

    vi.advanceTimersByTime(500);
    const deadClicks = events.filter((e) => e.name === "$dead_click");
    expect(deadClicks.length).toBeGreaterThanOrEqual(1);
    expect(deadClicks[0]?.props).toEqual({
      tag: "div",
      track_id: "pricing-badge",
    });

    detach();
  });

  it("suppresses $dead_click when DOM mutates, URL changes, selection changes, or element is interactive", () => {
    const { dom, events, detach } = setupFrictionHarness();

    const card = createMockElement({ tagName: "div" });
    dom.dispatchClick(card, 10, 10);
    dom.triggerMutation();
    vi.advanceTimersByTime(1100);

    dom.dispatchClick(card, 10, 10);
    dom.setHref("https://example.com/next");
    vi.advanceTimersByTime(1100);

    dom.dispatchClick(card, 10, 10);
    dom.dispatchSelectionChange("highlighted text");
    vi.advanceTimersByTime(1100);

    const btn = createMockElement({ tagName: "button" });
    dom.dispatchClick(btn, 10, 10);
    vi.advanceTimersByTime(1100);

    expect(events).toEqual([]);
    detach();
  });

  it("cancels pending dead-click checks and disconnects observers on detach", () => {
    const { dom, events, detach } = setupFrictionHarness();

    dom.dispatchClick(createMockElement({ tagName: "div" }), 10, 10);
    detach();
    vi.advanceTimersByTime(1000);

    expect(events).toEqual([]);
    expect(dom.getDisconnectedCount()).toBe(1);
  });
});
