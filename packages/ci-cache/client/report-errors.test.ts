import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function page(content: string | undefined, production = true) {
  const reload = vi.fn();
  const events = new EventTarget();
  const items = new Map<string, string>();
  vi.stubEnv("PROD", production);
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("location", { hostname: "localhost", reload });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
  });
  vi.stubGlobal("document", {
    querySelectorAll: () => [],
    querySelector: (selector: string) =>
      selector === 'meta[name="ci-cache-release"]' && content !== undefined
        ? { content }
        : null,
  });
  return { events, items, reload };
}

test.each(["1033069", "1033072"])(
  "stale page recovery uses serving release %s on initial import",
  async (release) => {
    const { events, items, reload } = page(release);
    await import("./report-errors.ts");
    events.dispatchEvent(new Event("vite:preloadError"));
    expect([...items.values()]).toContain(JSON.stringify([release]));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  },
);

test.each([undefined, "", "__CI_CACHE_RELEASE__"])(
  "rejects missing or unrendered production release %s",
  async (release) => {
    page(release);
    await expect(import("./report-errors.ts")).rejects.toThrow(
      "Missing CI cache release",
    );
  },
);

test("the local Vite server can serve the template directly", async () => {
  const { events, items } = page("__CI_CACHE_RELEASE__", false);
  await import("./report-errors.ts");
  events.dispatchEvent(new Event("vite:preloadError"));
  expect(items.size).toBe(0);
});
