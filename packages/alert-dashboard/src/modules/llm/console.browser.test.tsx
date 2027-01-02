import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  setupConsoleTests,
  TEST_NOW as NOW,
  type ConsoleOptions,
} from "./workbench/browser-harness.tsx";

const SESSION = "sess-codex-karpathy-0022";
const TRACE_ID = "aaaa1111bbbb2222cccc3333dddd4444";
/** What a turn and its archived request both state. */
const SHARED = {
  trace_id: TRACE_ID,
  session_id: SESSION,
  caller: "codex",
  host: "karpathy",
  billing_mode: "subscription",
  provider: "openai",
  model: "gpt-5.4-codex",
  input_tokens: 1000,
  output_tokens: 50,
  cost_usd: 0.01,
  status_code: 200,
};
const TURN = {
  ...SHARED,
  id: "1",
  launch_id: null,
  agent_key: null,
  hc_terminal: null,
  response_model: null,
  service_tier: null,
  duration_ms: 900,
  ttft_ms: 200,
  fallback_count: 0,
  cached_input_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
  cost_basis: "catalog",
  cost_basis_model: null,
  gross_catalog_cost_usd: null,
  complimentary_discount_usd: 0,
  created_at: "2026-12-16T10:00:00Z",
};
const ARCHIVED = {
  ...SHARED,
  span_id: "e1",
  parent_span_id: null,
  archive_bucket: "llm-archive",
  archive_key: "llm-archive/v1/guess.json.gz",
  sha256: "0".repeat(64),
  compressed_bytes: 1,
  uncompressed_bytes: 1,
  started_at: "2026-12-16T09:59:59Z",
  subject_kind: null,
  subject_id: null,
};
const mount = setupConsoleTests();

const notAvailable = (paths: readonly string[]): ConsoleOptions => ({
  intercept: ({ path }) =>
    paths.some((prefix) => path.startsWith(prefix))
      ? Response.json({ error: "not available" }, { status: 501 })
      : null,
});

const PAGES = [
  { path: "/llm", ready: "Largest sessions" },
  { path: "/llm/traces", ready: SESSION },
  { path: "/llm/traces?view=flat&status=4xx,5xx", ready: "loaded, none older" },
  {
    path: `/llm/traces?selected=session:${SESSION}`,
    ready: "Earlier context, sent again",
  },
  { path: "/llm/spend?reported=open", ready: "Provider API usage" },
  { path: "/llm/spend?selected=credit:xai", ready: "Monthly plan credit" },
  { path: "/llm/policies", ready: "Rotated key temporal" },
  {
    path: "/llm/policies?selected=key:11111111-1111-4111-8111-111111111102",
    ready: "Use this key",
  },
  { path: "/llm/policies?selected=key:", ready: "Create key" },
  { path: "/llm/policies?selected=alias:smart", ready: "Save alias" },
  { path: "/llm/models", ready: "muse-spark-preview" },
  {
    path: "/llm/models?selected=model:claude-sonnet-4-5",
    ready: "Aliases that use it",
  },
  { path: "/llm/fleet", ready: "Muse on desktop" },
  {
    path: "/llm/fleet?selected=host:macbook",
    ready: "Quota windows read here",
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
      await vi.waitFor(
        () => {
          expect(container.textContent).toContain(ready);
          expect(container.querySelector('[aria-busy="true"]')).toBeNull();
        },
        { timeout: 10_000 },
      );
      expectNoHorizontalOverflow();
      await expectNoAxeViolations(container);
    },
  );
});

describe("filters", () => {
  it("narrows every report from the rail and pops a filter from the trail", async () => {
    const { location, calls, container } = await mount("/llm/traces");
    await userEvent.click(page.getByRole("checkbox", { name: /^Anthropic/u }));
    await vi.waitFor(
      () => {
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
        expect(container.textContent).toContain("Matching turns");
      },
      { timeout: 10_000 },
    );
    await userEvent.click(page.getByRole("checkbox", { name: /^xAI/u }));
    await vi.waitFor(
      () => {
        expect(decodeURIComponent(location())).toContain(
          "provider=anthropic,xai",
        );
        for (const report of ["/sessions", "/spend", "/facets"]) {
          expect(
            calls.some(
              ({ path }) =>
                path.startsWith(`${report}?`) &&
                path.includes("provider=anthropic&provider=xai"),
            ),
          ).toBe(true);
        }
      },
      { timeout: 10_000 },
    );
    await expect
      .element(page.getByRole("checkbox", { name: /^Anthropic/u }))
      .toBeChecked();
    await userEvent.click(page.getByRole("button", { name: /Provider: xAI/u }));
    await userEvent.click(
      page.getByRole("button", { name: /Provider: Anthropic/u }),
    );
    await vi.waitFor(
      () => {
        expect(location()).not.toContain("provider");
      },
      { timeout: 10_000 },
    );
  });

  it("narrows the totals and the sessions to failed requests", async () => {
    const { calls } = await mount("/llm/traces?status=4xx,5xx");
    await vi.waitFor(
      () => {
        for (const report of ["/sessions", "/spend"]) {
          expect(
            calls.some(
              ({ path }) =>
                path.startsWith(`${report}?`) &&
                path.includes("status_class=4xx&status_class=5xx"),
            ),
          ).toBe(true);
        }
      },
      { timeout: 10_000 },
    );
  });

  it("asks for each report once, and again only on Refresh", async () => {
    const { calls } = await mount("/llm/traces");
    const refresh = page.getByRole("button", { name: "Refresh" });
    await expect.element(refresh).toBeVisible();
    const sessions = () =>
      calls.filter(({ path }) => path.startsWith("/sessions?")).length;
    expect(sessions()).toBe(1);
    await userEvent.click(refresh);
    await vi.waitFor(
      () => {
        expect(sessions()).toBe(2);
      },
      { timeout: 10_000 },
    );
  });
});

describe("long pages and names", () => {
  it("folds what providers report until asked, and keeps that in the URL", async () => {
    const { container, location } = await mount("/llm/spend");
    const show = page.getByRole("button", { name: "Show", exact: true });
    await expect.element(show).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(
      () => {
        expect(container.querySelector(".page-status")).not.toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(container.textContent).not.toContain("Provider API usage");
    await userEvent.click(show);
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain("Provider API usage");
        expect(location()).toContain("reported=open");
      },
      { timeout: 10_000 },
    );
  });

  it("starts a phone's tab strip at the current page", async () => {
    await setViewport(VIEWPORTS.mobile);
    const { container } = await mount("/llm/fleet");
    await vi.waitFor(
      () => {
        const tab = container.querySelector('.ui-tab[aria-current="page"]');
        expect(tab?.textContent).toBe("Fleet");
        expect(tab?.getBoundingClientRect().right).toBeLessThanOrEqual(
          VIEWPORTS.mobile.width,
        );
      },
      { timeout: 10_000 },
    );
  });

  it("names a session in full, whatever part of it fits", async () => {
    await mount(`/llm/traces?selected=session:${SESSION}`);
    await expect
      .element(page.getByRole("button", { name: SESSION, exact: true }).first())
      .toHaveAttribute("title", SESSION);
  });
});

describe("a busy gateway", () => {
  it("keeps one panel loading, then fills it, and leaves the rest alone", async () => {
    // The totals can take longer than a retry. Keep the sessions endpoint
    // busy until we observe both panels, then let the real retry succeed.
    let busy = true;
    let refusals = 0;
    const { container } = await mount("/llm/traces", {
      intercept: ({ path }) => {
        if (!busy || !path.startsWith("/sessions?")) return null;
        refusals += 1;
        return Response.json(
          { error: { code: "busy", message: "too many reports" } },
          { status: 429, headers: { "retry-after": "1" } },
        );
      },
    });
    await vi.waitFor(
      () => {
        expect(refusals).toBeGreaterThan(0);
        expect(container.textContent).toContain("Loading sessions…");
        expect(container.textContent).toContain("Error rate");
      },
      { timeout: 10_000 },
    );
    busy = false;
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain(SESSION);
        expect(container.textContent).toContain("Error rate");
      },
      { timeout: 10_000 },
    );
  });
});

describe("what needs attention", () => {
  it("names a shared budget at its cap, which refuses every key", async () => {
    const budget = {
      id: "66666666-6666-4666-8666-666666666601",
      provider: null,
      period: "monthly",
      soft_limit_usd: null,
      hard_limit_usd: 40,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      utilization_ratio: 1,
      soft_exceeded: false,
    };
    const { container } = await mount("/llm", {
      intercept: ({ path }) =>
        path === "/shared-budgets" ? Response.json([budget]) : null,
    });
    await vi.waitFor(
      () => {
        expect(
          container.querySelector(".llm-attention")?.textContent,
        ).toContain(
          "The shared budget for all providers is past its monthly hard limit",
        );
      },
      { timeout: 10_000 },
    );
  });

  it("says when it could not check the shared budgets", async () => {
    const { container } = await mount(
      "/llm",
      notAvailable(["/shared-budgets"]),
    );
    await vi.waitFor(
      () => {
        expect(container.textContent).toMatch(/Not checked.*shared budgets/u);
      },
      { timeout: 10_000 },
    );
  });
});

describe("a gateway that lacks a report", () => {
  it("shows no money on Spend, yet keeps what providers reported", async () => {
    const { container } = await mount(
      "/llm/spend?reported=open",
      notAvailable(["/finance", "/facets", "/spend"]),
    );
    await vi.waitFor(
      () => {
        for (const report of [
          "Period estimates",
          "Credit runway",
          "Verified balances",
          "Spend rollup",
          "Daily tokens",
        ]) {
          expect(container.textContent).toContain(
            `${report}: not available yet`,
          );
        }
        expect(container.textContent).toContain("Provider API usage");
      },
      { timeout: 10_000 },
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("$0.00");
  });

  it("takes no figure from a gateway that cannot group spend yet", async () => {
    const older = {
      provider: "openai",
      billing_mode: "api",
      request_count: 7,
      unpriced_request_count: 0,
    };
    const { container } = await mount("/llm/spend", {
      intercept: ({ path }) => {
        if (path.startsWith("/spend/daily")) {
          return Response.json([
            {
              ...older,
              day: "2026-12-16",
              cost_usd: 4321,
              input_tokens: 1,
              output_tokens: 1,
            },
          ]);
        }
        return path.startsWith("/spend")
          ? Response.json([
              {
                ...older,
                caller: "example-app",
                total_cost_usd: 4321,
                total_input_tokens: 1,
                total_output_tokens: 1,
              },
            ])
          : null;
      },
    });
    await vi.waitFor(
      () => {
        for (const report of ["Spend rollup", "Daily tokens"]) {
          expect(container.textContent).toContain(
            `${report}: not available yet`,
          );
        }
      },
      { timeout: 10_000 },
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toMatch(/4,?321|example-app/u);
  });

  it("keeps the older policies when shared budgets and the log are missing", async () => {
    const { container } = await mount(
      "/llm/policies",
      notAvailable(["/shared-budgets", "/audit-log", "/catalog"]),
    );
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain(
          "Shared budgets: not available yet",
        );
        expect(container.textContent).toContain(
          "Change log: not available yet",
        );
        expect(container.textContent).toContain("scout-for-lol");
        expect(container.textContent).toContain("o1-preview");
      },
      { timeout: 10_000 },
    );
  });

  it.each([
    { path: "/llm/models", report: "Model catalog" },
    { path: "/llm/fleet", report: "Fleet" },
  ])("says so on $path", async ({ path, report }) => {
    const { container } = await mount(
      path,
      notAvailable(["/catalog", "/fleet"]),
    );
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain(`${report}: not available yet`);
      },
      { timeout: 10_000 },
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("names each missing report and keeps the rest of the page", async () => {
    const { container } = await mount(
      "/llm",
      notAvailable(["/sessions", "/finance", "/facets", "/spend"]),
    );
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain("Sessions: not available yet");
        expect(container.textContent).toContain(
          "Credit runway: not available yet",
        );
        expect(container.textContent).toContain(
          "Daily spend: not available yet",
        );
        expect(container.textContent).toContain("5-hour session");
      },
      { timeout: 10_000 },
    );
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
    await vi.waitFor(
      () => {
        expect(location()).toContain("turn=10");
        expect(container.textContent).toContain("Turn 10 of 11");
      },
      { timeout: 10_000 },
    );
    await userEvent.keyboard("]]");
    await vi.waitFor(
      () => {
        expect(container.textContent).toContain("Turn 11 of 11");
      },
      { timeout: 10_000 },
    );
    await userEvent.click(page.getByRole("button", { name: /^Close/u }));
    await vi.waitFor(
      () => {
        expect(location()).not.toContain("selected");
      },
      { timeout: 10_000 },
    );
  });

  it.each([
    {
      link: { span_id: "e1", archive_key: "llm-archive/v1/own.json.gz" },
      shows: "",
      asks: "archive_key=llm-archive%2Fv1%2Fown.json.gz",
    },
    {
      link: { span_id: "e1", archive_key: null },
      shows: "No archive found for this turn.",
      asks: null,
    },
    { link: {}, shows: "Match not certain.", asks: "archive_key=" },
  ])("ties a turn with $link to its archive", async ({ link, shows, asks }) => {
    const { calls, container } = await mount(
      `/llm/traces?selected=session:${SESSION}`,
      {
        intercept: ({ path }) =>
          path.startsWith("/sessions/")
            ? Response.json([{ ...TURN, ...link }])
            : path.startsWith("/traces?session_id")
              ? Response.json([ARCHIVED])
              : null,
      },
    );
    await vi.waitFor(
      () => {
        const text = container.querySelector(".llm-inspector")?.textContent;
        expect(text).toContain("Turn 1 of 1");
        expect(text).toContain(shows);
        const payloads = calls.filter(({ path }) => path.includes("/payload"));
        expect(payloads.map(({ path }) => path)).toEqual(
          asks === null ? [] : [expect.stringContaining(asks)],
        );
        // Only a turn without a link needs the list of archived requests.
        expect(
          calls.some(({ path }) => path.startsWith("/traces?session_id")),
        ).toBe(!("span_id" in link));
      },
      { timeout: 10_000 },
    );
    expect(container.textContent?.includes("Match not certain")).toBe(
      !("span_id" in link),
    );
  });

  it.each([
    {
      search_cut: true,
      shows: "too long to search fully",
      spans: "too long to search fully",
    },
    {
      shows: "No archived messages for this request.",
      spans: "Neither Tempo nor the archive has spans",
    },
  ])("explains a missing archive: $shows", async ({ shows, spans, ...cut }) => {
    const { container } = await mount(
      `/llm/traces?selected=session:${SESSION}`,
      {
        intercept: ({ path }) =>
          path.startsWith("/sessions/")
            ? Response.json([
                { ...TURN, span_id: "e1", archive_key: ARCHIVED.archive_key },
              ])
            : path.includes("/payload")
              ? Response.json({
                  trace_id: TRACE_ID,
                  source: "none",
                  archive_object: null,
                  tempo_trace: null,
                  summary: null,
                  ...cut,
                })
              : null,
      },
    );
    const inspector = () =>
      container.querySelector(".llm-inspector")?.textContent;
    await vi.waitFor(
      () => {
        expect(inspector()).toContain(shows);
      },
      { timeout: 10_000 },
    );
    await userEvent.click(page.getByRole("radio", { name: "Spans" }));
    await vi.waitFor(
      () => {
        expect(inspector()).toContain(spans);
      },
      { timeout: 10_000 },
    );
  });

  it("shortens a long model in the table and names it in full when opened", async () => {
    const model = "llama-3.3-70b-versatile-long-context";
    const { container } = await mount("/llm/traces?view=flat", {
      intercept: ({ path }) =>
        path.startsWith("/traces?")
          ? Response.json([{ ...ARCHIVED, model }])
          : null,
    });
    await vi.waitFor(
      () => {
        const name = container.querySelector(".llm-entity-clip");
        const cell = name?.closest("td")?.getBoundingClientRect();
        expect(name?.textContent).toBe(model);
        expect(name?.getAttribute("title")).toBe(model);
        expect(name?.scrollWidth).toBeGreaterThan(
          name?.clientWidth ?? Infinity,
        );
        expect(name?.getBoundingClientRect().right).toBeLessThanOrEqual(
          cell?.right ?? 0,
        );
      },
      { timeout: 10_000 },
    );
    page.getByRole("button", { name: "codex", exact: true }).element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(
      () => {
        expect(container.querySelector(".llm-facts")?.textContent).toContain(
          model,
        );
      },
      { timeout: 10_000 },
    );
  });

  it("opens a trace named by an inbound link", async () => {
    const { container } = await mount(
      "/llm/traces?traceId=aaaa1111bbbb2222cccc3333dddd4444",
    );
    await vi.waitFor(
      () => {
        expect(
          container.querySelector(".llm-inspector")?.textContent,
        ).toContain("Trace");
        expect(
          container.querySelector(".llm-inspector [role='radiogroup']"),
        ).not.toBeNull();
      },
      { timeout: 10_000 },
    );
  });
});

function gatewayStatus(container: HTMLElement): string | undefined {
  return container.querySelector(".llm-context-chips .ui-chip")?.textContent;
}

describe("the page header", () => {
  it("names the page and each header status once", async () => {
    const { container } = await mount("/llm");
    await vi.waitFor(
      () => {
        expect(gatewayStatus(container)).toBe("Gateway live");
      },
      { timeout: 10_000 },
    );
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
    await vi.waitFor(
      () => {
        expect(gatewayStatus(container)).toBe("Global kill-switch active");
      },
      { timeout: 10_000 },
    );
  });
});

describe("the credit ledger", () => {
  it("opens from a provider's card and saves an edited plan", async () => {
    const { calls, location } = await mount("/llm/spend");
    await userEvent.click(
      page
        .getByRole("article")
        .getByRole("button", { name: "OpenAI", exact: true }),
    );
    await vi.waitFor(
      () => {
        expect(location()).toContain("selected=credit");
      },
      { timeout: 10_000 },
    );
    await userEvent.click(page.getByRole("button", { name: "Edit plan" }));
    const day = page.getByRole("textbox", { name: "Renews on day" });
    await userEvent.fill(day, "31");
    await userEvent.click(page.getByRole("button", { name: "Save plan" }));
    await expect
      .element(page.getByText("Enter a day from 1 to 28.").first())
      .toBeVisible();
    await expectNoAxeViolations();
    const writes = () => calls.filter(({ method }) => method === "PATCH");
    expect(writes()).toEqual([]);

    await userEvent.fill(day, "14");
    await userEvent.click(page.getByRole("button", { name: "Save plan" }));
    await vi.waitFor(
      () => {
        expect(writes()).toHaveLength(1);
        expect(writes()[0]).toMatchObject({ path: "/finance/plans/openai" });
        expect(writes()[0]?.body).toContain('"billing_cycle_day":14');
      },
      { timeout: 10_000 },
    );
    await expect
      .element(page.getByRole("button", { name: "Edit plan" }))
      .toBeVisible();
  });

  it("saves once either of two conflicting days is corrected", async () => {
    const { calls } = await mount("/llm/spend?selected=credit:groq");
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Amount (USD)" }),
      "5",
    );
    await userEvent.fill(page.getByLabelText("Added on (UTC)"), "2026-12-10");
    await userEvent.fill(
      page.getByLabelText("Expires after (UTC)"),
      "2026-12-05",
    );
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await expect
      .element(page.getByText(/^Credit cannot expire/u).first())
      .toBeVisible();
    await userEvent.fill(page.getByLabelText("Added on (UTC)"), "2026-12-01");
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await vi.waitFor(
      () => {
        expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
  });

  it("reads the credits again when a new one gets no answer", async () => {
    const { calls } = await mount("/llm/spend?selected=credit:groq", {
      intercept: ({ method }) =>
        method === "POST" ? new Response("", { status: 504 }) : null,
    });
    const reads = () =>
      calls.filter(({ path }) => path.startsWith("/finance/summary")).length;
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Amount (USD)" }),
      "12.5",
    );
    const before = reads();
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await expect
      .element(page.getByRole("alert").getByText(/may have been made/u))
      .toBeVisible();
    await vi.waitFor(
      () => {
        expect(reads()).toBeGreaterThan(before);
      },
      { timeout: 10_000 },
    );
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
  });

  it("adds credit, and deletes it only after a yes", async () => {
    const { calls } = await mount("/llm/spend?selected=credit:groq");
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Amount (USD)" }),
      "12.5",
    );
    await userEvent.click(page.getByRole("button", { name: "Add credit" }));
    await expect.element(page.getByText(/left of \$12\.50/u)).toBeVisible();

    const deletes = () => calls.filter(({ method }) => method === "DELETE");
    await userEvent.click(page.getByRole("button", { name: "Delete" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    expect(deletes()).toEqual([]);
    await userEvent.click(
      dialog.getByRole("button", { name: "Delete credit" }),
    );
    await vi.waitFor(
      () => {
        expect(deletes()).toHaveLength(1);
        expect(document.body.textContent).toContain("No credit in these days.");
      },
      { timeout: 10_000 },
    );
  });
});

describe("the spend rollup", () => {
  it("groups by another dimension and narrows the page to one row", async () => {
    const { calls, location } = await mount("/llm/spend");
    await userEvent.click(page.getByRole("radio", { name: "Model" }));
    await vi.waitFor(
      () => {
        expect(location()).toContain("groupBy=model");
        expect(calls.some(({ path }) => path.includes("group_by=model"))).toBe(
          true,
        );
      },
      { timeout: 10_000 },
    );
    await userEvent.click(
      page
        .getByRole("table", { name: "Spend rollup" })
        .getByRole("button", { name: "gpt-5.4-mini" }),
    );
    await vi.waitFor(
      () => {
        expect(location()).toContain("model=gpt-5.4-mini");
      },
      { timeout: 10_000 },
    );
  });
});

describe("models and hosts", () => {
  it("opens a model from the table, then the requests behind it", async () => {
    const { location } = await mount("/llm/models?provider=openai");
    const catalog = page.getByRole("table", { name: "Model catalog" });
    await expect
      .element(catalog.getByRole("button", { name: "gpt-5.4", exact: true }))
      .toBeVisible();
    expect(
      catalog.getByRole("button", { name: /^claude/u }).query(),
    ).toBeNull();
    const text = catalog.element().textContent;
    expect(text).toContain("OpenAI · deprecated · price only");
    expect(text).not.toMatch(/current|null/u);
    await userEvent.click(
      catalog.getByRole("button", { name: "gpt-5.4", exact: true }),
    );
    await vi.waitFor(
      () => {
        expect(location()).toContain("selected=model");
      },
      { timeout: 10_000 },
    );
    await userEvent.click(page.getByRole("link", { name: "See requests" }));
    await vi.waitFor(
      () => {
        expect(location()).toContain("/llm/traces");
        expect(location()).toContain("model=gpt-5.4");
      },
      { timeout: 10_000 },
    );
  });

  it("lists a workstation that never reported, as unknown", async () => {
    await mount("/llm/fleet");
    const row = page
      .getByRole("table", { name: "Host setup" })
      .getByRole("row", { name: /^jobs/u });
    await expect.element(row).toBeVisible();
    const text = row.element().textContent;
    expect(text).toContain("Never");
    expect(text).toContain("Unknown");
    await userEvent.click(row.getByRole("button", { name: "jobs" }));
    await expect
      .element(page.getByText(/has never reported from this host/u))
      .toBeVisible();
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
    expect(dialog.element().textContent).toMatch(
      /every API request, from all \d+ enabled virtual keys/u,
    );
    expect(dialog.element().textContent).toContain("are not stopped");
    await expectNoAxeViolations();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(writes()).toEqual([]);

    await userEvent.click(page.getByRole("button", { name: "Kill switch" }));
    await userEvent.click(dialog.getByRole("button", { name: /^Stop/u }));
    await vi.waitFor(
      () => {
        expect(writes()).toHaveLength(1);
        expect(writes()[0]?.body).toContain('"active":true');
      },
      { timeout: 10_000 },
    );
    await expect
      .element(page.getByRole("alert").getByText(/global kill switch is on/u))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Resume API traffic" }))
      .toBeVisible();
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
    await vi.waitFor(
      () => {
        const card = container.querySelector(
          '[aria-label="Claude quota card"]',
        );
        expect(card?.textContent).toContain("Stale · last read");
        expect(card?.textContent).toContain("Usage unavailable");
        expect(card?.querySelector('[role="meter"]')).toBeNull();
      },
      { timeout: 10_000 },
    );
  });

  it("swaps two providers in Herdr's order", async () => {
    const { container, calls } = await mount("/llm");
    const order = () =>
      [...container.querySelectorAll(".llm-quota-name")]
        .slice(0, 2)
        .map((element) => element.textContent);
    await vi.waitFor(() => expect(order()).toEqual(["Claude", "Codex"]), {
      timeout: 10_000,
    });
    await userEvent.click(
      page.getByRole("button", { name: "Move Codex up in Herdr priority" }),
    );
    // Each write refreshes the console. After the first, both providers
    // have rank one and the original alphabetical order is still correct.
    await vi.waitFor(() => expect(order()).toEqual(["Codex", "Claude"]), {
      timeout: 10_000,
    });
    const writes = calls.filter(
      ({ method, path }) => method !== "GET" && path === "/priorities",
    );
    expect(writes.map(({ method }) => method)).toEqual(["POST", "POST"]);
    expect(
      writes.map(({ body }): unknown => JSON.parse(body ?? "null")),
    ).toEqual([
      { provider: "openai", priority: 1 },
      { provider: "anthropic", priority: 2 },
    ]);
  });
});
