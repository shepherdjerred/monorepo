import { afterEach, describe, expect, it } from "vitest";
import { type PromotionTab, useHarness } from "./promotion-harness.ts";

const REMOVE_FRAME = "(document.querySelector('iframe').remove(), true)";
const REPLACE_FRAME =
  "(document.querySelector('iframe').replaceWith(document.createElement('iframe')), true)";

describe("embedded frames that close while the page is read", () => {
  const harness = useHarness();

  afterEach(() => {
    harness().hooks.beforeFrameTree = null;
  });

  /** Runs the script after the main frame is read, before the embedded one. */
  function beforeEmbeddedFrame(
    tab: PromotionTab,
    script: string,
    times: number,
  ) {
    let reads = 0;
    harness().hooks.beforeFrameTree = async () => {
      reads += 1;
      if (reads % 2 === 0 && reads / 2 <= times) await tab.evaluate(script);
    };
  }

  it("reads the page again without the closed frame", async () => {
    const tab = await harness().open("/composer");
    beforeEmbeddedFrame(tab, REMOVE_FRAME, 1);
    const nodes = await tab.nodes();
    const names = nodes.map((node) => node.name);
    expect(names).toContain("Submit a link");
    expect(names).not.toContain("Framed heading");
    await tab.close();
  }, 30_000);

  it("asks the caller to retry when a frame closes in both reads", async () => {
    const tab = await harness().open("/composer");
    beforeEmbeddedFrame(tab, REPLACE_FRAME, 2);
    expect(await tab.get("snapshot?mode=accessibility")).toMatchObject({
      status: 409,
      body: { code: "page_changed", retryable: true },
    });
    await tab.close();
  }, 30_000);

  it("asks the caller to retry a capture that lost a frame", async () => {
    const tab = await harness().open("/composer");
    beforeEmbeddedFrame(tab, REMOVE_FRAME, 1);
    expect(await tab.get("capture")).toMatchObject({
      status: 409,
      body: { code: "page_changed", retryable: true },
    });
    await tab.close();
  }, 30_000);

  it.each([
    ["the main frame", 1, "Frame with the given frameId is not found."],
    ["any other reason", 2, "Accessibility has not been enabled."],
  ])(
    "still fails for %s",
    async (_, failingRead, message) => {
      const tab = await harness().open("/composer");
      let reads = 0;
      harness().hooks.beforeFrameTree = () => {
        reads += 1;
        return reads === failingRead
          ? Promise.reject(new Error(message))
          : Promise.resolve();
      };
      expect(await tab.get("snapshot?mode=accessibility")).toMatchObject({
        status: 500,
      });
      expect(reads).toBe(failingRead);
      await tab.close();
    },
    30_000,
  );
});
