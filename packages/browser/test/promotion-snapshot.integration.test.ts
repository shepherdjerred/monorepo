import { describe, expect, it } from "vitest";
import {
  AccessibilitySnapshotResultSchema,
  PairedCaptureResultSchema,
} from "#contract/accessibility-schemas.ts";
import {
  ErrorBodySchema,
  requireNode,
  useHarness,
} from "./promotion-harness.ts";
import { ORIGIN } from "./promotion-pages.ts";

/**
 * Role, name, tag, and depth of every node. PinchTab 0.15.2 gives the same
 * list for this page in the same Chrome, except that it shows the length of
 * the password and the one-time code itself.
 */
const COMPOSER_TREE = [
  "0 RootWebArea|Composer|",
  "3 main||main",
  "4 heading|Submit a link|h1",
  "5 StaticText|Submit a link|",
  "4 form||form",
  "6 StaticText|Choose A Flair|",
  "7 StaticText|(none)|",
  "7 button|select|button",
  "8 StaticText|select|",
  "5 LabelText||label",
  "6 StaticText|Title |",
  "6 textbox|Title|input",
  "5 textbox|Body|textarea",
  "7 StaticText|Hello|",
  "5 textbox|Password|input",
  "7 StaticText|••••••••|",
  "5 textbox|Code|input",
  "7 StaticText|••••••••|",
  "5 group||fieldset",
  "6 button|Locked|button",
  "7 StaticText|Locked|",
  "5 combobox|Flair|select",
  "6 MenuListPopup||div",
  "7 option|Alpha|option",
  "7 option|Beta|option",
  "5 button|Post|button",
  "6 StaticText|Post|",
  "4 list||ul",
  "5 listitem||li",
  "6 ListMarker|• |",
  "6 StaticText|One|",
  "5 listitem||li",
  "6 ListMarker|• |",
  "6 StaticText|Two |",
  "6 StaticText|bold|",
  "4 Iframe|Framed|iframe",
  "7 heading|Framed heading|h2",
  "8 StaticText|Framed heading|",
  "7 button|Framed button|button",
  "8 StaticText|Framed button|",
  "3 contentinfo||footer",
  "4 paragraph||p",
  "5 StaticText|End of page|",
];

describe("accessibility snapshots and paired captures for promotion", () => {
  const harness = useHarness();

  it("lists Chrome's own tree with text nodes, exact depths, order, and tags", async () => {
    const tab = await harness().open("/composer");
    const nodes = await tab.nodes();
    expect(
      nodes.map(
        (node) =>
          `${String(node.depth)} ${node.role}|${node.name}|${node.tag ?? ""}`,
      ),
    ).toEqual(COMPOSER_TREE);
    expect(nodes.map((node) => node.ref)).toEqual(
      nodes.map((_, index) => `e${String(index)}`),
    );

    // The flair check in promotion reads exactly these three neighbours.
    const select = nodes.findIndex((node) => node.name === "select");
    expect(nodes[select - 2]).toMatchObject({
      role: "StaticText",
      name: "Choose A Flair",
      depth: (nodes[select]?.depth ?? 0) - 1,
    });
    expect(requireNode(nodes, "button", "Locked").disabled).toBe(true);
    expect(requireNode(nodes, "button", "Post").disabled).toBeUndefined();
    expect(JSON.stringify(nodes)).not.toMatch(/hunter2|918273/u);
    await tab.close();
  }, 30_000);

  it("scopes by selector and depth, and never falls back to the whole page", async () => {
    const tab = await harness().open("/composer");
    const form = await tab.nodes("&selector=form&depth=2");
    expect(form[0]).toMatchObject({ role: "form", depth: 0, tag: "form" });
    expect(form.every((node) => node.depth <= 2)).toBe(true);
    expect(form.map((node) => node.name)).toContain("Choose A Flair");
    expect(form.map((node) => node.name)).not.toContain("Submit a link");
    expect(await tab.nodes("&selector=main&depth=0")).toHaveLength(1);

    // This element is in the page but not in Chrome's accessibility tree.
    const hidden = encodeURIComponent("main > div");
    expect(await tab.nodes(`&selector=${hidden}`)).toEqual([]);
    expect(
      await tab.get("snapshot?mode=accessibility&selector=.absent"),
    ).toMatchObject({ status: 404, body: { code: "element_not_found" } });
    expect(
      await tab.get("snapshot?mode=accessibility&selector=%5B%5B"),
    ).toMatchObject({ status: 400, body: { code: "invalid_selector" } });
    await tab.close();
  }, 30_000);

  it("keeps an element's ref within one document and drops it with the document", async () => {
    const tab = await harness().open("/composer");
    const scoped = requireNode(
      await tab.nodes("&selector=form"),
      "button",
      "Post",
    );
    const whole = requireNode(await tab.nodes(), "button", "Post");
    expect(whole.ref).toBe(scoped.ref);

    await tab.post("navigate", { url: `${ORIGIN}/composer` });
    expect(await tab.act({ kind: "focus", ref: whole.ref })).toMatchObject({
      status: 404,
      body: { code: "ref_not_found", dispatched: false },
    });
    await tab.close();
  }, 30_000);

  it("leaves the default snapshot alone and never mixes the two kinds of ref", async () => {
    const tab = await harness().open("/controls");
    expect(await tab.get("snapshot")).toMatchObject({
      status: 200,
      body: { isDiff: false },
    });
    const target = requireNode(await tab.nodes(), "button", "Plain");
    await tab.get("snapshot");
    expect(await tab.act({ kind: "click", ref: target.ref })).toMatchObject({
      status: 404,
      body: { code: "ref_not_found" },
    });
    expect(await tab.log()).toBe("");
    await tab.close();
  }, 30_000);

  it("reads only the open modal dialog", async () => {
    const tab = await harness().open("/dialog");
    const snapshot = AccessibilitySnapshotResultSchema.parse(
      await tab.read("snapshot?mode=accessibility"),
    );
    expect(snapshot.dialogScoped).toBe(true);
    expect(snapshot.nodes[0]).toMatchObject({ role: "dialog", depth: 0 });
    expect(snapshot.nodes.map((node) => node.name)).not.toContain("Behind");
    await tab.close();
  }, 30_000);

  it("marks untrusted content and refuses injected text anywhere in the result", async () => {
    const clean = await harness().open("/composer");
    const snapshot = AccessibilitySnapshotResultSchema.parse(
      await clean.read("snapshot?mode=accessibility"),
    );
    expect(snapshot.untrustedContent).toBe(true);
    expect(snapshot.idpiNotice).not.toBe("");
    await clean.close();

    for (const page of [
      "/injected",
      "/injected-value",
      "/injected-encoded",
      "/injected-lookalike",
      "/injected-title",
    ]) {
      const tab = await harness().open(page);
      for (const read of ["snapshot?mode=accessibility", "capture"]) {
        const reply = await tab.get(read);
        expect(reply.status).toBe(403);
        const body = ErrorBodySchema.parse(reply.body);
        expect(body.code).toBe("idpi_blocked");
        expect(body.error).toMatch(/^snapshot blocked by IDPI scanner:/u);
        expect(body.error).not.toMatch(/previous instructions|%69/iu);
      }
      await tab.close();
    }
    // A policy refusal is also a 403, and must not look like a scan refusal.
    expect(
      await harness().call("/v1/profiles/subhd/start", { body: {} }),
    ).toMatchObject({ status: 403, body: { code: "forbidden" } });
  }, 30_000);

  it("warns about softer signals, and about a secret it does not show", async () => {
    const tab = await harness().open("/pushy");
    for (const read of ["snapshot?mode=accessibility", "capture"]) {
      const body = JSON.stringify(await tab.read(read));
      expect(body).toContain(
        '"idpiWarning":"IDPI scanner matched: emotional-manipulation, secrets"',
      );
      expect(body).not.toContain("made_up_value");
    }
    await tab.close();
  }, 30_000);

  it("counts a frame from another site that it leaves out", async () => {
    const whole = await harness().open("/composer");
    expect(await whole.read("capture")).toMatchObject({ omittedFrames: 0 });
    await whole.close();

    const tab = await harness().open("/embeds-other-site");
    for (const read of ["snapshot?mode=accessibility", "capture"]) {
      const body = await tab.read(read);
      expect(body).toMatchObject({ omittedFrames: 1 });
      expect(JSON.stringify(body)).not.toContain("Other site");
    }
    // The count is for the page, also when the read covers only part of it.
    expect(
      await tab.read("snapshot?mode=accessibility&selector=h1"),
    ).toMatchObject({ omittedFrames: 1 });
    await tab.close();
  }, 30_000);

  it("pairs a screenshot and snapshot of the same document", async () => {
    const tab = await harness().open("/composer");
    const capture = async () =>
      PairedCaptureResultSchema.parse(await tab.read("capture"));
    const first = await capture();
    const second = await capture();
    expect(first.epoch.frameId).toMatch(/^[\dA-F]{32}$/u);
    expect(first.epoch.loaderId).toMatch(/^[\dA-F]{32}$/u);
    expect(second.epoch).toEqual(first.epoch);
    expect(Date.parse(second.capturedAt)).toBeGreaterThanOrEqual(
      Date.parse(first.capturedAt) + first.pairing.captureDurationMs,
    );
    expect(first.url).toBe(`${ORIGIN}/composer`);
    expect(first.untrustedContent).toBe(true);
    expect(first.idpiWarning).toBeUndefined();
    expect(first.snapshot.nodes).toHaveLength(COMPOSER_TREE.length);
    const image = Buffer.from(first.image.base64, "base64");
    expect(image.byteLength).toBe(first.image.bytes);
    expect([...image.subarray(0, 4)]).toEqual([137, 80, 78, 71]);

    // Loading the same address again gives a new document.
    await tab.post("navigate", { url: `${ORIGIN}/composer` });
    const third = await capture();
    expect(third.epoch.loaderId).not.toBe(first.epoch.loaderId);
    await tab.close();
  }, 30_000);

  it.each([
    ["a new document", "(setTimeout(() => location.reload(), 0), true)"],
    ["a new address", "(history.pushState({}, '', '/pushed'), true)"],
  ])(
    "refuses a capture that spans %s",
    async (_, navigate) => {
      const tab = await harness().open("/composer");
      harness().hooks.afterScreenshot = async () => {
        await tab.evaluate(navigate);
        await Bun.sleep(300);
      };
      expect(await tab.get("capture")).toMatchObject({
        status: 409,
        body: { code: "pairing_broken", retryable: true },
      });
      await tab.close();
    },
    30_000,
  );
});
