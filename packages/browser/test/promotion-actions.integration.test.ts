import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ErrorBodySchema,
  onPage,
  requireNode,
  useHarness,
} from "./promotion-harness.ts";
import { ORIGIN } from "./promotion-pages.ts";

const REFUSED = { retryable: true, dispatched: false };

describe("checked actions for promotion", () => {
  const harness = useHarness();

  it("clicks once with a trusted pointer and reports what happened", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const plain = requireNode(await tab.nodes(), "button", "Plain");
      const reply = await tab.post("action", {
        kind: "click",
        ref: plain.ref,
        humanize: false,
      });
      expect(reply).toMatchObject({
        status: 200,
        body: {
          ok: true,
          success: true,
          kind: "click",
          tabId: tab.id,
          url: `${ORIGIN}/controls`,
          navigated: false,
          openedTabIds: [],
          result: { clicked: true },
        },
      });
      expect(await tab.log()).toBe("plain;");
      expect(await tab.evaluate("window.moves")).toBeGreaterThan(0);
    });
  }, 30_000);

  it.each([
    ["#covered", "element_occluded", "element is occluded: top=div"],
    ["#inert", "pointer_blocked", "pointer-events=none"],
    ["#late", "element_occluded", "element is occluded: top=div"],
    ["#off", "element_hidden", "element is hidden"],
    ["#ghost", "element_hidden", "element is hidden"],
  ])(
    "refuses to click %s and never falls back to a scripted click",
    async (selector, code, reason) => {
      await onPage(harness(), "/controls", async (tab) => {
        const reply = await tab.act({ kind: "click", selector });
        expect(reply).toMatchObject({
          status: 422,
          body: { code, ...REFUSED },
        });
        expect(ErrorBodySchema.parse(reply.body).error).toContain(
          `action click: `,
        );
        expect(ErrorBodySchema.parse(reply.body).error).toContain(reason);
        expect(await tab.log()).toBe("");
      });
    },
    30_000,
  );

  it("checks what is on top inside a shadow root as well", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const nodes = await tab.nodes();
      const inside = requireNode(nodes, "button", "Inside card");
      const under = requireNode(nodes, "button", "Under");
      expect(await tab.act({ kind: "click", ref: under.ref })).toMatchObject({
        status: 422,
        body: { code: "element_occluded", ...REFUSED },
      });
      expect(await tab.log()).toBe("");
      expect(await tab.act({ kind: "click", ref: inside.ref })).toMatchObject({
        status: 200,
      });
      expect(await tab.log()).toBe("card;");
    });
  }, 30_000);

  it("scrolls to an element and clicks one inside an iframe", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      expect(await tab.act({ kind: "click", selector: "#far" })).toMatchObject({
        status: 200,
      });
      expect(await tab.log()).toBe("far;");
    });
    await onPage(harness(), "/composer", async (tab) => {
      const framed = requireNode(await tab.nodes(), "button", "Framed button");
      expect(await tab.act({ kind: "click", ref: framed.ref })).toMatchObject({
        status: 200,
      });
      const after = await tab.nodes();
      expect(requireNode(after, "button", "Framed clicked").ref).toBe(
        framed.ref,
      );
    });
  }, 30_000);
});

describe("checked actions: navigation and submission", () => {
  const harness = useHarness();

  it.each([
    ["a link", "#link", "/next"],
    ["a scripted address change", "#push", "/pushed"],
    ["a reload of the same address", "#reload", "/controls"],
    ["a page that takes a second to answer", "#slow", "/slow"],
  ])(
    "reports %s as an undeclared navigation",
    async (_, selector, target) => {
      await onPage(harness(), "/controls", async (tab) => {
        expect(await tab.act({ kind: "click", selector })).toMatchObject({
          status: 409,
          body: {
            code: "navigation_changed",
            dispatched: true,
            retryable: false,
            details: { url: `${ORIGIN}${target}` },
          },
        });
      });
      await onPage(harness(), "/controls", async (tab) => {
        expect(
          await tab.act({ kind: "click", selector, waitNav: true }),
        ).toMatchObject({
          status: 200,
          body: { navigated: true, url: `${ORIGIN}${target}` },
        });
      });
    },
    30_000,
  );

  it("does not call a jump within the page a navigation", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      expect(
        await tab.act({ kind: "click", selector: "#fragment" }),
      ).toMatchObject({
        status: 200,
        body: { navigated: false, url: `${ORIGIN}/controls#part` },
      });
      expect(
        await tab.act({ kind: "click", selector: "#plain", waitNav: true }),
      ).toMatchObject({ status: 200, body: { navigated: false } });
    });
  }, 30_000);

  it("submits once and says how the page ended", async () => {
    await onPage(harness(), "/composer", async (tab) => {
      const post = requireNode(await tab.nodes(), "button", "Post");
      const reply = await tab.act({
        kind: "click",
        ref: post.ref,
        submit: true,
      });
      expect(reply).toMatchObject({
        status: 200,
        body: {
          navigated: true,
          result: {
            clicked: true,
            postState: {
              status: "succeeded",
              signal: "url_changed",
              dispatch: "acknowledged",
              before: { url: `${ORIGIN}/composer`, dialogOpen: false },
            },
          },
        },
      });
      requireNode(await tab.nodes(), "heading", "Thread Bumped");
    });
    await onPage(harness(), "/dialog", async (tab) => {
      const ok = requireNode(await tab.nodes(), "button", "OK");
      expect(
        await tab.act({ kind: "click", ref: ok.ref, submit: true }),
      ).toMatchObject({
        status: 200,
        body: {
          navigated: false,
          postState: { status: "succeeded", signal: "dialog_closed" },
        },
      });
    });
    await onPage(harness(), "/controls", async (tab) => {
      expect(
        await tab.act({ kind: "click", selector: "#plain", submit: true }),
      ).toMatchObject({
        status: 200,
        body: {
          postState: { status: "pending", signal: "no_terminal_change" },
        },
      });
      expect(await tab.log()).toBe("plain;");
    });
  }, 45_000);

  it("rejects contradictory requests before touching the page", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const bad = [
        { kind: "click", selector: "#plain", submit: true, waitNav: true },
        { kind: "hover", selector: "#plain", submit: true },
        { kind: "click", selector: "#plain", submit: true, humanize: true },
        { kind: "click", selector: "#plain", force: true },
        { kind: "click", selector: "#plain", ref: "e1" },
        { kind: "click" },
        { kind: "scroll", scrollY: 0 },
        { kind: "press", selector: "#field", key: "NoSuchKey" },
      ];
      for (const body of bad) {
        expect(await tab.act(body)).toMatchObject({ status: 400 });
      }
      expect(await tab.log()).toBe("");
      // Only a declared option may turn checks off, never a misspelt type.
      expect(
        await tab.act({ kind: "click", selector: "#plain", checked: false }),
      ).toMatchObject({ status: 400 });
      expect(await tab.log()).toBe("");
    });
  }, 30_000);

  it("keeps elements behind an open dialog out of reach", async () => {
    await onPage(harness(), "/dialog", async (tab) => {
      expect(
        await tab.act({ kind: "click", selector: "#behind" }),
      ).toMatchObject({
        status: 404,
        body: { code: "element_not_found", dispatched: false },
      });
      const hideDialog = (hidden: boolean) =>
        tab.evaluate(
          `document.querySelector('[role=dialog]').hidden = ${String(hidden)}`,
        );
      await hideDialog(true);
      const behind = requireNode(await tab.nodes(), "button", "Behind");
      await hideDialog(false);
      expect(await tab.act({ kind: "click", ref: behind.ref })).toMatchObject({
        status: 400,
        body: { code: "outside_dialog", dispatched: false },
      });
      expect(await tab.evaluate("document.title")).toBe("Dialog");
    });
  }, 30_000);
});

describe("checked actions: keyboard, entry, and pointer", () => {
  const harness = useHarness();

  it("says so when the page is replaced while a script runs", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      expect(
        await tab.post("evaluate", {
          expression: "(location.reload(), new Promise(() => {}))",
        }),
      ).toMatchObject({ status: 409, body: { code: "page_replaced" } });
      // The same reload can interrupt the next read as well.
      await expect
        .poll(() => tab.post("evaluate", { expression: "document.title" }))
        .toMatchObject({ status: 200, body: { result: "Controls" } });
    });
  }, 30_000);

  it("focuses without a click and types with the keyboard", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const nodes = await tab.nodes();
      const plain = requireNode(nodes, "button", "Plain");
      expect(await tab.act({ kind: "focus", ref: plain.ref })).toMatchObject({
        status: 200,
        body: { result: { clicked: false, focused: true } },
      });
      expect(await tab.log()).toBe("");
      expect(await tab.evaluate("document.activeElement.id")).toBe("plain");
      await tab.act({ kind: "press", key: "Space" });
      expect(await tab.log()).toBe("plain;");
      await tab.act({ kind: "press", key: "Tab" });
      expect(await tab.evaluate("document.activeElement.id")).toBe("covered");
      await tab.act({ kind: "press", key: "Shift+Tab" });
      expect(await tab.evaluate("document.activeElement.id")).toBe("plain");

      expect(await tab.act({ kind: "focus", selector: "#log" })).toMatchObject({
        status: 422,
        body: { code: "not_focusable", ...REFUSED },
      });
    });
  }, 30_000);

  it("fills, types, and selects, and says when it could not", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const value = "document.querySelector('#field').value";
      await tab.act({ kind: "fill", selector: "#field", text: "new" });
      expect(await tab.evaluate(value)).toBe("new");
      await tab.act({ kind: "type", selector: "#field", text: "er" });
      expect(await tab.evaluate(value)).toBe("newer");
      await tab.act({ kind: "fill", selector: "#field", text: "" });
      expect(await tab.evaluate(value)).toBe("");
      expect(
        await tab.act({ kind: "fill", selector: "#readonly", text: "x" }),
      ).toMatchObject({ status: 422, body: { code: "not_editable" } });
    });
    await onPage(harness(), "/composer", async (tab) => {
      const flair = requireNode(await tab.nodes(), "combobox", "Flair");
      await tab.act({ kind: "select", ref: flair.ref, value: "Beta" });
      expect(await tab.evaluate("document.querySelector('select').value")).toBe(
        "b",
      );
      expect(
        await tab.act({ kind: "select", ref: flair.ref, value: "Gamma" }),
      ).toMatchObject({ status: 422, body: { code: "no_match" } });
    });
  }, 30_000);

  it("moves straight to the target only when humanize is false", async () => {
    const TrackSchema = z.array(z.tuple([z.number(), z.number()]));
    const track = async (humanize: boolean) => {
      let moves: [number, number][] = [];
      await onPage(harness(), "/controls", async (tab) => {
        // Chromium coalesces rapid mousemove events per animation frame under
        // CI load, so read getCoalescedEvents() on pointermove to see every
        // dispatched trajectory step.
        await tab.evaluate(
          "(window.track = [], addEventListener('pointermove', (e) => { const list = e.getCoalescedEvents?.() ?? []; for (const p of list.length ? list : [e]) window.track.push([p.clientX, p.clientY]); }), true)",
        );
        await tab.act({ kind: "hover", selector: "#plain", humanize });
        moves = TrackSchema.parse(await tab.evaluate("window.track"));
      });
      return moves;
    };
    const straight = await track(false);
    expect(straight).toHaveLength(1);
    const humanized = await track(true);
    expect(humanized.length).toBeGreaterThan(3);
  }, 30_000);

  it("hovers only what a pointer can reach", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      expect(
        await tab.act({ kind: "hover", selector: "#covered" }),
      ).toMatchObject({ status: 422, body: { code: "element_occluded" } });
      expect(await tab.act({ kind: "hover", selector: "#late" })).toMatchObject(
        { status: 200, body: { result: { hovered: true, clicked: false } } },
      );
      expect(
        await tab.evaluate(
          "getComputedStyle(document.querySelector('#menu')).display",
        ),
      ).toBe("block");
    });
  }, 30_000);
});

describe("checked actions: popups, dialogs, and reads", () => {
  const harness = useHarness();

  it("gives a page the click opened its own tab", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const reply = await tab.act({ kind: "click", selector: "#popup" });
      const { openedTabIds } = z
        .object({ openedTabIds: z.array(z.string()).length(1) })
        .parse(reply.body);
      const [opened = ""] = openedTabIds;
      expect(
        await harness().call(`/v1/tabs/${opened}/snapshot?mode=accessibility`),
      ).toMatchObject({ status: 200, body: { url: `${ORIGIN}/next` } });
      await harness().call(`/v1/tabs/${opened}/close`, { body: {} });
    });
  }, 30_000);

  it("declines a JavaScript question and reports it", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      expect(
        await tab.act({ kind: "click", selector: "#confirm" }),
      ).toMatchObject({
        status: 409,
        body: {
          code: "dialog_dismissed",
          dispatched: true,
          details: { dialog: "confirm" },
        },
      });
      expect(await tab.log()).toBe("no;");
    });
  }, 30_000);

  it("reads an element's state and never reads a missing one as false", async () => {
    await onPage(harness(), "/controls", async (tab) => {
      const nodes = await tab.nodes();
      const plain = requireNode(nodes, "button", "Plain").ref;
      const far = requireNode(nodes, "button", "Far").ref;
      expect(await tab.read(`visible?selector=${plain}`)).toEqual({
        visible: true,
        onScreen: true,
      });
      expect(await tab.read(`visible?selector=${far}`)).toEqual({
        visible: true,
        onScreen: false,
      });
      expect(await tab.read("visible?selector=%23off")).toEqual({
        visible: false,
      });
      expect(await tab.read(`enabled?selector=${plain}`)).toEqual({
        enabled: true,
      });
      expect(await tab.read("attr?selector=%23off&name=data-kind")).toEqual({
        value: "x",
      });
      expect(await tab.read(`attr?selector=${plain}&name=data-kind`)).toEqual({
        value: null,
      });
      for (const read of ["visible", "enabled", "attr"]) {
        for (const [target, code] of [
          ["%23absent", "element_not_found"],
          ["e9999", "ref_not_found"],
        ]) {
          expect(
            await tab.get(`${read}?selector=${String(target)}&name=id`),
          ).toMatchObject({ status: 404, body: { code } });
        }
      }
    });
    await onPage(harness(), "/composer", async (tab) => {
      const locked = requireNode(await tab.nodes(), "button", "Locked").ref;
      expect(await tab.read(`enabled?selector=${locked}`)).toEqual({
        enabled: false,
      });
    });
  }, 30_000);

  it("reports the HTTP status and retry delay of a page", async () => {
    await onPage(harness(), "/next", async (tab) => {
      expect(
        await tab.post("navigate", { url: `${ORIGIN}/limited` }),
      ).toMatchObject({
        status: 200,
        body: { httpStatus: 429, retryAfter: "120" },
      });
      // Only a name that did not resolve proves that no request was sent.
      expect(
        await tab.post("navigate", { url: "https://unresolved.example/" }),
      ).toMatchObject({
        status: 500,
        body: {
          code: "navigation_failed",
          retryable: true,
          details: { netError: "ERR_NAME_NOT_RESOLVED", requestSent: false },
        },
      });
    });
  }, 30_000);
});
