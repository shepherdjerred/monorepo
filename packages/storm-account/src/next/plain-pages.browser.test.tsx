import { Hono } from "hono";
import { beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { failOnConsoleErrors } from "@shepherdjerred/storm-theme/testing/console-errors";
import { mountPageShell } from "@shepherdjerred/storm-theme/testing/page-shell";
import pageHtml from "#page/page.html?raw";
import { addSubmitOnce } from "#account/server/oauth/pages.ts";
import { codePage, codeQuestion } from "#account/server/pages.ts";
import { themedShell } from "#account/server/site/shell.ts";
import { fillPalette, renderAccountChrome } from "./frame/account-chrome.ts";
import palettesCss from "./styles/palettes.css?raw";
import "./styles/plain.css";

const SUMMER = new Date("2026-07-15T12:00:00Z");
const shell = themedShell(renderAccountChrome(pageHtml, SUMMER), {
  cookie: "",
  now: SUMMER,
  connected: true,
});
const PAGES = {
  code: codePage(shell, "/code", "wrong"),
  question: codeQuestion(shell, { to: "MadeUpAlex", from: "as MadeUpSam" }),
};

failOnConsoleErrors();
beforeEach(() => {
  document.body.className = "accountPlain";
});

test.each(
  (["code", "question"] as const).flatMap((name) =>
    (["light", "dark"] as const).flatMap((mode) =>
      [390, 800, 1440].map((width) => [name, mode, width] as const),
    ),
  ),
)(
  "the %s page fits and passes axe in %s at %s wide",
  async (name, mode, width) => {
    await page.viewport(width, 844);
    mountPageShell(String(await PAGES[name]), {
      palette: fillPalette(palettesCss, SUMMER),
      mode,
    });
    await expect.element(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Connected accounts" }))
      .toBeVisible();
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(width);
    // A button outside a form does nothing without a script.
    for (const button of page.getByRole("button").elements())
      expect(button.closest("form")).not.toBeNull();
  },
);

test("a code that didn't work is explained at its field", async () => {
  mountPageShell(String(await PAGES.code), {
    palette: fillPalette(palettesCss, SUMMER),
    mode: "light",
  });
  const field = page.getByRole("textbox", { name: "Code from /settings web" });
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  await expect
    .element(field)
    .toHaveAccessibleDescription(
      "That code did not work. Check it, or get a new one in Minecraft.",
    );
});

/** Whether a form sent now would leave the page. */
const press = () =>
  document.body.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true }),
  );

// Last, because its script stays on the page.
test("the forum's question is sent once, until someone comes back to it", async () => {
  const app = new Hono();
  addSubmitOnce(app);
  const served = await app.request("/oauth/submit-once.js");
  const script = document.createElement("script");
  script.src = URL.createObjectURL(await served.blob());
  const loaded = vi.fn();
  script.addEventListener("load", loaded);
  document.head.append(script);
  await vi.waitFor(() => {
    expect(loaded).toHaveBeenCalledOnce();
  });
  expect([press(), press(), press()]).toEqual([true, false, false]);
  dispatchEvent(new Event("pageshow"));
  expect([press(), press()]).toEqual([true, false]);
});
