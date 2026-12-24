import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  VIEWPORTS,
  extractRequestUrl,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";

import { paletteStore } from "./platform/palette.tsx";
import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "./test-mount.tsx";

installHubJsdomGlobals();
const { mount, cleanup } = createHubMountHarness();

const FAILED = {
  error: {
    message: "down",
    code: -32_603,
    data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
  },
};

/** Hub's tRPC API with only the rail status answering, or nothing at all. */
function stubHub(railStatus: object | null): void {
  vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = new URL(extractRequestUrl(input), "http://localhost");
    const procedures = url.pathname.replace("/trpc/", "").split(",");
    const entries = procedures.map((procedure) => {
      if (procedure !== "search.railStatus") return FAILED;
      return railStatus === null ? FAILED : { result: { data: railStatus } };
    });
    return Promise.resolve(
      Response.json(
        url.searchParams.get("batch") === "1" ? entries : entries[0],
      ),
    );
  });
}

function switcherCount(container: HTMLElement): string | null | undefined {
  return container
    .querySelector('button[aria-label$=" consoles"]')
    ?.getAttribute("aria-label");
}

afterEach(async () => {
  act(() => {
    paletteStore.setOpen(false);
  });
  cleanup();
  vi.restoreAllMocks();
  hiddenConsoles.set([]);
  await setViewport();
});

describe("consoles Hub hides", () => {
  it("leave Hub's switcher, launcher and palette commands", async () => {
    stubHub({ consoles: {}, hiddenConsoles: ["agents"] });
    await setViewport(VIEWPORTS.desktop);
    const { container } = await mount("/");
    await vi.waitFor(() => {
      expect(switcherCount(container)).toBe("All 14 consoles");
    }, 10_000);
    await vi.waitFor(() => {
      const launcher = [...container.querySelectorAll(".launcher-card")].map(
        (link) => link.textContent,
      );
      expect(launcher).toContain("Delivery");
      expect(launcher).not.toContain("Agents");
    }, 10_000);

    act(() => {
      paletteStore.setOpen(true);
    });
    await vi.waitFor(() => {
      const options = [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent,
      );
      expect(options).toContain("Open Delivery");
      expect(options).not.toContain("Open Agents");
    });
  }, 20_000);

  it("stay hidden while Hub fails after a recent answer, and show without one", async () => {
    await setViewport(VIEWPORTS.desktop);
    hiddenConsoles.set(["agents"]);
    const keep = vi.spyOn(hiddenConsoles, "keepRecent");
    stubHub(null);
    const recent = await mount("/");
    await vi.waitFor(() => {
      expect(keep).toHaveBeenCalledOnce();
    }, 10_000);
    expect(switcherCount(recent.container)).toBe("All 14 consoles");
    cleanup();

    hiddenConsoles.set([]);
    const { container } = await mount("/");
    await vi.waitFor(() => {
      expect(keep).toHaveBeenCalledTimes(2);
    }, 10_000);
    expect(switcherCount(container)).toBe("All 15 consoles");
  }, 20_000);
});
