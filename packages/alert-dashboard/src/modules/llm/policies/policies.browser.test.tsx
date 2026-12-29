import { Temporal } from "@js-temporal/polyfill";
import {
  expectNoAxeViolations,
  setTheme,
  setViewport,
  THEMES,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { clockTime } from "#client/time.ts";
import {
  setupConsoleTests,
  TEST_NOW,
  type RecordedCall,
} from "#modules/llm/workbench/browser-harness.tsx";

const SCOUT = "11111111-1111-4111-8111-111111111102";
const mount = setupConsoleTests();

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const dialogButton = (name: string) =>
  page.getByRole("dialog").getByRole("button", { name, exact: true });
const writes = (calls: readonly RecordedCall[]) =>
  calls.filter(({ method }) => method !== "GET");

/** What a click in the middle of an element would hit. */
function elementAtCentre(element: Element): Element | null {
  const box = element.getBoundingClientRect();
  return document.elementFromPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
  );
}

const rateHeader = (at: Temporal.Instant) =>
  page.getByRole("columnheader", {
    name: `Rate, minute to ${clockTime(at.epochMilliseconds)}`,
  });

describe("the keys table", () => {
  it("says which minute the rates cover, until Refresh reads them again", async () => {
    await mount("/llm/policies");
    const read = Temporal.Instant.from(TEST_NOW);
    await expect.element(rateHeader(read)).toBeVisible();
    const later = read.add({ minutes: 12 });
    vi.setSystemTime(later.epochMilliseconds);
    await userEvent.click(page.getByRole("button", { name: "Refresh" }));
    await expect.element(rateHeader(later)).toBeVisible();
  });
});

describe("a new secret", () => {
  it("is shown once when a key is created, and kept nowhere", async () => {
    const { calls, cached, location } = await mount("/llm/policies");
    await userEvent.click(button("New key"));
    await userEvent.click(button("Create key"));
    await expect.element(page.getByText("Enter a name.").first()).toBeVisible();
    expect(writes(calls)).toEqual([]);

    for (const name of ["Name", "Workload", "Owner"]) {
      await userEvent.fill(
        page.getByRole("textbox", { name, exact: true }),
        "nightly",
      );
    }
    await userEvent.click(button("Create key"));
    const box = page.getByRole("region", { name: "New secret" });
    await expect.element(box).toBeVisible();
    const secret = box.element().querySelector("code")?.textContent ?? "";
    expect(secret.length).toBeGreaterThan(20);
    expect(box.element().textContent).toContain("It is also undeclared");
    await vi.waitFor(
      () => {
        expect(cached()).toContain("nightly");
      },
      { timeout: 10_000 },
    );
    expect(cached()).not.toContain(secret);
    expect(location()).not.toContain(secret);
    expect(calls.some(({ path }) => path.includes(secret))).toBe(false);
    await expectNoAxeViolations();

    await userEvent.click(button("I have saved it"));
    await expect.element(button("Rotate")).toBeVisible();
    expect(document.documentElement.outerHTML).not.toContain(secret);
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain(secret);
  });

  it("replaces the old one only after a confirmed rotation", async () => {
    const { calls, cached } = await mount(
      `/llm/policies?selected=key:${SCOUT}`,
    );
    await userEvent.click(button("Rotate"));
    await expect.element(dialogButton("Rotate key")).toBeVisible();
    await expectNoAxeViolations();
    await userEvent.click(dialogButton("Cancel"));
    expect(writes(calls)).toEqual([]);

    await userEvent.click(button("Rotate"));
    await userEvent.click(dialogButton("Rotate key"));
    const box = page.getByRole("region", { name: "New secret" });
    await expect.element(box).toBeVisible();
    expect(writes(calls)).toMatchObject([
      { path: `/keys/${SCOUT}/rotate`, body: '{"grace_seconds":86400}' },
    ]);
    const secret = box.element().querySelector("code")?.textContent ?? "";
    expect(secret).not.toBe("");
    expect(cached()).not.toContain(secret);
    await userEvent.click(button("I have saved it"));
    expect(document.documentElement.outerHTML).not.toContain(secret);
  });

  it("keeps the dialog open with the reason when a rotation fails", async () => {
    await mount(`/llm/policies?selected=key:${SCOUT}`, {
      intercept: ({ path }) =>
        path.endsWith("/rotate")
          ? Response.json({ error: "the vault is sealed" }, { status: 502 })
          : null,
    });
    await userEvent.click(button("Rotate"));
    await userEvent.click(dialogButton("Rotate key"));
    await expect
      .element(page.getByRole("dialog").getByText("the vault is sealed"))
      .toBeVisible();
  });
});

const lost = (suffix: string) => ({
  intercept: ({ method, path }: RecordedCall) =>
    method === "POST" && path.endsWith(suffix)
      ? new Response("", { status: 504 })
      : null,
});
const keyReads = (calls: readonly RecordedCall[]) =>
  calls.filter(({ method, path }) => method === "GET" && path === "/keys")
    .length;

describe("a key change that gets no answer", () => {
  it("says that a rotation's secret is lost, and reads the keys again", async () => {
    const { calls } = await mount(
      `/llm/policies?selected=key:${SCOUT}`,
      lost("/rotate"),
    );
    await userEvent.click(button("Rotate"));
    const before = keyReads(calls);
    await userEvent.click(dialogButton("Rotate key"));
    await expect
      .element(page.getByRole("dialog").getByText(/new secret is lost/u))
      .toBeVisible();
    await vi.waitFor(
      () => {
        expect(keyReads(calls)).toBeGreaterThan(before);
      },
      { timeout: 10_000 },
    );
    expect(writes(calls)).toHaveLength(1);
  });

  it("says that a new key may exist, and sends it once", async () => {
    const { calls } = await mount("/llm/policies", lost("/keys"));
    await userEvent.click(button("New key"));
    for (const name of ["Name", "Workload", "Owner"]) {
      await userEvent.fill(
        page.getByRole("textbox", { name, exact: true }),
        "nightly",
      );
    }
    const before = keyReads(calls);
    await userEvent.click(button("Create key"));
    await expect
      .element(page.getByText(/no secret was received/u))
      .toBeVisible();
    await vi.waitFor(
      () => {
        expect(keyReads(calls)).toBeGreaterThan(before);
      },
      { timeout: 10_000 },
    );
    expect(writes(calls)).toHaveLength(1);
  });
});

describe("a virtual key", () => {
  it("opens from the table, and an edit clears a limit", async () => {
    const { calls, location } = await mount("/llm/policies");
    await userEvent.click(button("scout-for-lol"));
    await vi.waitFor(
      () => {
        expect(location()).toContain("selected=key");
      },
      { timeout: 10_000 },
    );
    await userEvent.click(button("Edit key"));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Requests a minute" }),
      "",
    );
    await userEvent.click(button("Save key"));
    await vi.waitFor(
      () => {
        expect(writes(calls)).toHaveLength(1);
        expect(writes(calls)[0]).toMatchObject({
          method: "PATCH",
          path: `/keys/${SCOUT}`,
        });
        expect(writes(calls)[0]?.body).toContain('"rpm_limit":null');
        expect(writes(calls)[0]?.body).not.toContain("expires_at");
      },
      { timeout: 10_000 },
    );
    await expect.element(button("Edit key")).toBeVisible();
  });

  it("is deleted only after a yes, which also closes it", async () => {
    const { calls, location } = await mount(
      `/llm/policies?selected=key:${SCOUT}`,
    );
    const actions = page
      .getByRole("complementary")
      .getByRole("button", { name: "Delete" });
    await userEvent.click(actions.first());
    await expect.element(dialogButton("Delete key")).toBeVisible();
    expect(writes(calls)).toEqual([]);
    await userEvent.click(dialogButton("Delete key"));
    await vi.waitFor(
      () => {
        expect(writes(calls)).toMatchObject([
          { method: "DELETE", path: `/keys/${SCOUT}` },
        ]);
        expect(location()).not.toContain("selected");
      },
      { timeout: 10_000 },
    );
  });

  it("gets a budget, and refuses a soft limit above the cap", async () => {
    const { calls } = await mount(`/llm/policies?selected=key:${SCOUT}`);
    await userEvent.click(button("Set budget"));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Soft limit (USD)" }),
      "9",
    );
    const cap = page.getByRole("textbox", { name: "Cap (USD)" });
    await userEvent.fill(cap, "4");
    await userEvent.click(button("Save budget"));
    await expect
      .element(
        page.getByText("The soft limit cannot be above the cap.").first(),
      )
      .toBeVisible();
    expect(writes(calls)).toEqual([]);
    await userEvent.fill(cap, "12");
    await userEvent.click(button("Save budget"));
    await vi.waitFor(
      () => {
        expect(writes(calls)[0]).toMatchObject({
          path: "/budgets",
          body: JSON.stringify({
            virtual_key_id: SCOUT,
            period: "daily",
            soft_limit_usd: 9,
            hard_limit_usd: 12,
          }),
        });
      },
      { timeout: 10_000 },
    );
  });
});

describe("routing and blocking", () => {
  it("reorders an alias's fallbacks and saves the whole chain", async () => {
    const { calls } = await mount("/llm/policies?selected=alias:smart");
    await expect.element(button("Move Fallback 2 down")).toBeDisabled();
    await userEvent.click(button("Move Fallback 2 up"));
    await userEvent.click(button("Save alias"));
    await vi.waitFor(
      () => {
        expect(writes(calls)).toHaveLength(1);
        expect(writes(calls)[0]?.body).toContain(
          '"fallback_chain":[{"provider":"google","model":"gemini-2.5-pro"},{"provider":"openai","model":"gpt-5.4"}]',
        );
      },
      { timeout: 10_000 },
    );
  });

  it("offers a gateway from before chains only one fallback", async () => {
    await mount("/llm/policies?selected=alias:old", {
      intercept: ({ path }) =>
        path === "/aliases"
          ? Response.json([
              {
                alias: "old",
                target_provider: "openai",
                target_model: "gpt-5.4",
                fallback_provider: "xai",
                fallback_model: "grok-3",
                enabled: true,
                updated_at: "2026-12-01T00:00:00Z",
              },
            ])
          : null,
    });
    await expect.element(button("Add fallback")).toBeDisabled();
  });

  it.each(THEMES)(
    "keeps a switch's buttons in view beside the inspector (%s)",
    async (theme) => {
      await setViewport({ width: 1440, height: 900 });
      setTheme(theme);
      const { container } = await mount(`/llm/policies?selected=key:${SCOUT}`);
      // The room that Hub's navigation takes, which the harness leaves out.
      container.style.marginInlineStart =
        "calc(var(--ui-rail) + var(--ui-sidebar))";
      await expect.element(button("Rotate")).toBeVisible();
      // The panel has the same name as the scrolling table inside it.
      const table = page.getByRole("region", { name: "Kill switches" }).last();
      const actions = table.getByRole("button", {
        name: /^(?:Allow|Block|Delete)$/,
      });
      await expect.element(actions.first()).toBeVisible();
      const scroller = table.element();
      scroller.scrollIntoView({ block: "center" });
      expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
      expect(scroller.scrollLeft).toBe(0);
      const view = scroller.getBoundingClientRect();
      // At least one switch, each with two buttons.
      expect(actions.elements().length).toBeGreaterThanOrEqual(2);
      for (const action of actions.elements()) {
        const box = action.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(view.left);
        expect(box.right).toBeLessThanOrEqual(view.right);
        expect(action.contains(elementAtCentre(action))).toBe(true);
      }
      await expectNoAxeViolations();

      // The column under the buttons comes out when the keyboard reaches it.
      const changed = table.getByRole("button", { name: "Changed" }).element();
      if (!(changed instanceof HTMLElement))
        throw new TypeError("not a button");
      changed.focus();
      expect(changed.contains(elementAtCentre(changed))).toBe(true);
    },
  );

  it("blocks a provider, and allows a model again, each after a yes", async () => {
    const { calls } = await mount("/llm/policies");
    await userEvent.click(button("Block…"));
    await userEvent.click(dialogButton("Block requests"));
    await expect
      .element(page.getByText("Choose a provider.").first())
      .toBeVisible();
    // Text is faint until the dialog has faded in.
    await Promise.all(document.getAnimations().map(({ finished }) => finished));
    await expectNoAxeViolations();
    await userEvent.click(
      page.getByRole("dialog").getByRole("combobox", { name: "Provider" }),
    );
    await userEvent.click(page.getByRole("option", { name: "xAI" }));
    expect(writes(calls)).toEqual([]);
    await userEvent.click(dialogButton("Block requests"));
    await vi.waitFor(
      () => {
        expect(writes(calls)).toHaveLength(1);
        expect(writes(calls)[0]?.body).toContain(
          '"scope":"provider","target":"xai"',
        );
        expect(page.getByRole("dialog").query()).toBeNull();
      },
      { timeout: 10_000 },
    );
    await userEvent.click(button("Allow").first());
    expect(writes(calls)).toHaveLength(1);
    await userEvent.click(dialogButton("Allow requests"));
    await vi.waitFor(
      () => {
        expect(writes(calls)[1]?.body).toContain('"active":false');
      },
      { timeout: 10_000 },
    );
  });
});
