import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  extractRequestUrl,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useHubRailStatus } from "./rail-status-store.ts";

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.sessionStorage.clear();
  hiddenConsoles.set([]);
});

function Probe({ hubOrigin }: { readonly hubOrigin: string }) {
  const status = useHubRailStatus({ hubOrigin });
  return <p id="probe">{status === undefined ? "waiting" : "settled"}</p>;
}

/** Loads the rail status from an origin of its own, so nothing is cached. */
async function load(name: string, response: Response): Promise<void> {
  globalThis.sessionStorage.clear();
  const origin = `https://${name}.invalid`;
  const fetched = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input) =>
      extractRequestUrl(input).startsWith(origin)
        ? Promise.resolve(response)
        : Promise.reject(new TypeError("unexpected request")),
    );
  const unmount = await mountBrowserNode(<Probe hubOrigin={origin} />);
  try {
    await vi.waitFor(() => {
      expect(document.querySelector("#probe")?.textContent).toBe("settled");
    });
    expect(fetched).toHaveBeenCalledTimes(1);
  } finally {
    await unmount();
    fetched.mockRestore();
  }
}

describe("useHubRailStatus and the hidden consoles", () => {
  test("takes Hub's answer, keeps it through a failure, and clears it without the field", async () => {
    await load(
      "hides",
      Response.json({ consoles: {}, hiddenConsoles: ["agents"] }),
    );
    expect(hiddenConsoles.ids()).toEqual(["agents"]);

    await load("restarting", new Response("down", { status: 503 }));
    expect(hiddenConsoles.ids()).toEqual(["agents"]);

    await load("without-field", Response.json({ consoles: {} }));
    expect(hiddenConsoles.ids()).toEqual([]);
  });

  test("lists every console when Hub fails and no answer is saved", async () => {
    await load("never-answered", new Response("down", { status: 503 }));
    expect(hiddenConsoles.ids()).toEqual([]);
  });
});
