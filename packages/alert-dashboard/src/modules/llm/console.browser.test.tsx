import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { fixedClock } from "#shared/time";

import {
  mountLlmConsole,
  type ConsoleOptions,
} from "./workbench/browser-harness.tsx";

// Both reach for the file system or S3; the fixture gateway needs neither.
vi.mock("@shepherdjerred/llm-observability", () => ({
  readArchiveObject: vi.fn(),
}));
vi.mock("#server/platform/upstream-proxy", () => ({
  createHubOperatorCheck: vi.fn(),
  resolveHubUpstreamConfig: vi.fn(),
}));

const NOW = "2026-12-16T18:00:00Z";
const SESSION = "sess-codex-karpathy-0022";
const cleanups: (() => void)[] = [];

async function mount(path: string, options?: ConsoleOptions) {
  const mounted = await mountLlmConsole(path, options);
  cleanups.push(mounted.unmount);
  return mounted;
}

const notAvailable = (paths: readonly string[]): ConsoleOptions => ({
  intercept: ({ path }) =>
    paths.some((prefix) => path.startsWith(prefix))
      ? Response.json({ error: "not available" }, { status: 501 })
      : null,
});

beforeEach(async () => {
  vi.setSystemTime(fixedClock(NOW).now().epochMilliseconds);
  localStorage.clear();
  await setViewport(VIEWPORTS.desktop);
});

afterEach(() => {
  for (const unmount of cleanups.splice(0)) unmount();
  vi.useRealTimers();
});

const PAGES = [
  { path: "/llm", ready: "Largest sessions" },
  { path: "/llm/traces", ready: SESSION },
  { path: "/llm/traces?view=flat&status=error", ready: "loaded, none older" },
  {
    path: `/llm/traces?selected=session:${SESSION}`,
    ready: "Earlier context, sent again",
  },
] as const;

describe("LLM Console pages", () => {
  it.each(
    PAGES.flatMap((entry) =>
      THEMES.flatMap((theme) =>
        (["desktop", "mobile"] as const).map((viewport) => ({
          ...entry,
          theme,
          viewport,
        })),
      ),
    ),
  )(
    "$path is accessible and fits in $theme at $viewport width",
    async ({ path, ready, theme, viewport }) => {
      setTheme(theme);
      await setViewport(VIEWPORTS[viewport]);
      const { container } = await mount(path);
      await vi.waitFor(() => {
        expect(container.textContent).toContain(ready);
        expect(container.querySelector('[aria-busy="true"]')).toBeNull();
      });
      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
  );
});

describe("filters", () => {
  it("narrows every report from the rail and pops a filter from the trail", async () => {
    const { location, calls, container } = await mount("/llm/traces");
    await userEvent.click(page.getByRole("button", { name: /^Anthropic/u }));
    await vi.waitFor(() => {
      expect(location()).toContain("provider=anthropic");
      for (const report of ["/sessions", "/spend", "/facets"]) {
        expect(
          calls.some(
            ({ path }) =>
              path.startsWith(`${report}?`) &&
              path.includes("provider=anthropic"),
          ),
        ).toBe(true);
      }
      expect(container.textContent).not.toContain(SESSION);
    });
    await userEvent.click(
      page.getByRole("button", { name: /Provider: Anthropic/u }),
    );
    await vi.waitFor(() => {
      expect(location()).not.toContain("provider");
    });
  });

  it("says when the totals ignore an active filter", async () => {
    const { container } = await mount("/llm/traces?view=flat&status=error");
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "These totals cover every status and cost basis",
      );
    });
  });
});

describe("a gateway that lacks a report", () => {
  it("names each missing report and keeps the rest of the page", async () => {
    const { container } = await mount(
      "/llm",
      notAvailable(["/sessions", "/finance", "/facets", "/spend"]),
    );
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Sessions: not available yet");
      expect(container.textContent).toContain("Daily spend: not available yet");
      expect(container.textContent).toContain("5-hour session");
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("$0.00");
  });
});

describe("the session inspector", () => {
  it("steps through turns with the bracket keys and keeps the turn in the URL", async () => {
    const { location, container } = await mount(
      `/llm/traces?selected=session:${SESSION}`,
    );
    await expect
      .element(page.getByText("Turn 11 of 11", { exact: true }))
      .toBeVisible();
    await userEvent.keyboard("[[");
    await vi.waitFor(() => {
      expect(location()).toContain("turn=10");
      expect(container.textContent).toContain("Turn 10 of 11");
    });
    await userEvent.keyboard("]]");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Turn 11 of 11");
    });
    await userEvent.click(page.getByRole("button", { name: /^Close/u }));
    await vi.waitFor(() => {
      expect(location()).not.toContain("selected");
    });
  });

  it("opens a trace named by an inbound link", async () => {
    const { container } = await mount(
      "/llm/traces?traceId=aaaa1111bbbb2222cccc3333dddd4444",
    );
    await vi.waitFor(() => {
      expect(container.querySelector(".llm-inspector")?.textContent).toContain(
        "Trace",
      );
      expect(
        container.querySelector(".llm-inspector [role='radiogroup']"),
      ).not.toBeNull();
    });
  });
});

function gatewayStatus(container: HTMLElement): string | undefined {
  return container.querySelector(".llm-context-chips .ui-chip")?.textContent;
}

describe("the page header", () => {
  it("names the page and each header status once", async () => {
    const { container } = await mount("/llm");
    await vi.waitFor(() => {
      expect(gatewayStatus(container)).toBe("Gateway live");
    });
    expect(document.title).toBe("Overview · LLM Console · Hub");
  });

  it("names an active global kill-switch once", async () => {
    const { container } = await mount("/llm", {
      intercept: ({ method, path }) =>
        method === "GET" && path === "/kill-switches"
          ? Response.json([
              {
                id: "123e4567-e89b-42d3-a456-426614174099",
                scope: "global",
                target: "*",
                active: true,
                reason: "Test halt",
                updated_at: NOW,
              },
            ])
          : null,
    });
    await vi.waitFor(() => {
      expect(gatewayStatus(container)).toBe("Global kill-switch active");
    });
  });
});

describe("the global kill switch", () => {
  it("changes nothing until it is confirmed", async () => {
    const { calls } = await mount("/llm");
    const writes = () =>
      calls.filter(
        ({ method, path }) => method !== "GET" && path.startsWith("/kill"),
      );
    await userEvent.click(page.getByRole("button", { name: "Kill switch" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expectNoAxeViolations();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(writes()).toEqual([]);

    await userEvent.click(page.getByRole("button", { name: "Kill switch" }));
    await userEvent.click(dialog.getByRole("button", { name: /^Stop/u }));
    await vi.waitFor(() => {
      expect(writes()).toHaveLength(1);
      expect(writes()[0]?.body).toContain('"active":true');
    });
  });
});

describe("subscription quotas", () => {
  it("shows a passed reset as stale and an absent reading as unavailable", async () => {
    const { container } = await mount("/llm", {
      intercept: ({ path }) =>
        path.startsWith("/quotas")
          ? Response.json([
              {
                provider: "anthropic",
                account_key: "a",
                source_cli: "claude",
                host: "macbook",
                plan_tier: null,
                credits_balance: null,
                captured_at: NOW,
                windows: [
                  {
                    window_id: "5h",
                    window_label: "5-hour session",
                    window_kind: "rolling",
                    used_percent: 42,
                    resets_at: NOW,
                  },
                  {
                    window_id: "7d",
                    window_label: "7-day window",
                    window_kind: "rolling",
                    used_percent: null,
                    resets_at: null,
                  },
                ],
              },
            ])
          : null,
    });
    await vi.waitFor(() => {
      const card = container.querySelector('[aria-label="Claude quota card"]');
      expect(card?.textContent).toContain("Stale · last read");
      expect(card?.textContent).toContain("Usage unavailable");
      expect(card?.querySelector('[role="meter"]')).toBeNull();
    });
  });

  it("swaps two providers in Herdr's order", async () => {
    const { container, calls } = await mount("/llm");
    const names = () =>
      [...container.querySelectorAll(".llm-quota-name")].map(
        (element) => element.textContent,
      );
    await vi.waitFor(() => {
      expect(names().slice(0, 2)).toEqual(["Claude", "Codex"]);
    });
    await userEvent.click(
      page.getByRole("button", { name: "Move Codex up in Herdr priority" }),
    );
    await vi.waitFor(() => {
      expect(names().slice(0, 2)).toEqual(["Codex", "Claude"]);
    });
    expect(
      calls.filter(
        ({ method, path }) => method !== "GET" && path === "/priorities",
      ),
    ).toHaveLength(2);
  });
});
