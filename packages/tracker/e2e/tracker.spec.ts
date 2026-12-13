import { expect, test, type Page } from "@playwright/test";
import { choose } from "./data-helpers.ts";

async function prepareBoard(page: Page, title: string) {
  await page.goto("/board");
  await page
    .getByRole("button", { name: "New issue", exact: true })
    .last()
    .click();
  await page.getByLabel("Issue title", { exact: true }).fill(title);
  // ⌘ Enter creates in place; adding Shift opens the new issue.
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(page).toHaveURL(/\/issues\/AI-\d+$/u);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const identifier = page.url().split("/").at(-1);
  await choose(
    page.getByRole("combobox", { name: "Status", exact: true }),
    "In progress",
  );
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveAttribute("data-value", "In progress");
  await page.goto("/board");
  // A carried card is inert, so it is found by its issue, not its role.
  const card = page
    .getByRole("group", { name: "Board" })
    .locator(`[data-row-issue="${identifier ?? ""}"]`)
    .filter({ hasText: title });
  const target = page.getByRole("region", { name: "Todo", exact: true });
  const handle = card.getByRole("button", {
    name: `Move ${identifier ?? ""}`,
    exact: true,
  });
  // The phone top bar sticks over the viewport's upper edge. The minimum
  // scroll that marks the handle "in view" can leave that handle underneath
  // the bar, so a touch there hits the bar and the card never starts
  // dragging. Center it in the scrollport, clear of the bar.
  await handle.evaluate((element) => {
    element.scrollIntoView({ block: "center", inline: "center" });
  });
  return { card, target, handle };
}

async function moveBoardCardWithKeyboard(
  page: Page,
  { card, handle }: Awaited<ReturnType<typeof prepareBoard>>,
) {
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(card).toHaveAttribute("data-dragging", "");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[id^="DndLiveRegion"]')).toContainText(
    "over Todo",
  );
  await page.keyboard.press("Space");
}

test("board also supports desktop keyboard and mobile long-press touch", async ({
  page,
}, info) => {
  const title = `Accessible board ${info.project.name} ${String(Date.now())}`;
  const { card, target, handle } = await prepareBoard(page, title);
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes("issues.move") &&
      response.request().method() === "POST",
  );
  if (info.project.name === "desktop") {
    await moveBoardCardWithKeyboard(page, { card, target, handle });
  } else {
    const origin = await handle.boundingBox();
    if (origin === null) throw new Error("Touch handle is not visible");
    const point = {
      x: origin.x + origin.width / 2,
      y: origin.y + origin.height / 2,
    };
    const onHandle = await handle.evaluate((element, { x, y }) => {
      const hit = globalThis.document.elementFromPoint(x, y);
      return hit !== null && element.contains(hit);
    }, point);
    if (!onHandle) {
      throw new Error("Touch point is not on the move handle");
    }
    // Advance the two competing long-press timers while the finger stays on
    // the handle: dnd-kit lifts at 250ms and the issue menu opens at 500ms.
    await page.clock.install();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point],
    });
    await page.clock.fastForward(250);
    await expect(card).toHaveAttribute("data-dragging", "");
    await page.clock.fastForward(500);
    await page.clock.resume();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          globalThis.requestAnimationFrame(() => {
            resolve();
          });
        }),
    );
    await expect(page.getByRole("menu", { name: /Actions for/u })).toHaveCount(
      0,
    );
    const viewportWidth = page.viewportSize()?.width ?? 390;
    // Stay well inside the board's 5% horizontal autoscroll bands (`x <= 19.5`
    // and `x >= 370.5` on 390px) whenever aiming at Todo, so aiming cannot
    // trigger reverse right-edge autoscroll back over In progress before drop.
    const safeMinX = 40;
    const safeMaxX = viewportWidth - 40;
    const touchY = origin.y + origin.height / 2;
    const safeTodoRange = async () => {
      const rect = await target.boundingBox();
      if (rect === null) return null;
      const left = Math.max(safeMinX, rect.x + 20);
      const right = Math.min(safeMaxX, rect.x + rect.width - 20);
      return right >= left ? { left, right, rect } : null;
    };
    const waitForBoardStill = async () => {
      await page.getByRole("group", { name: "Board" }).evaluate(
        (board) =>
          new Promise<void>((resolve) => {
            let last = board.scrollLeft;
            let still = 0;
            const frame = () => {
              still = board.scrollLeft === last ? still + 1 : 0;
              last = board.scrollLeft;
              if (still === 2) resolve();
              else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          }),
      );
    };
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 5, y: touchY }],
    });
    await expect
      .poll(async () => (await safeTodoRange()) !== null, { intervals: [16] })
      .toBe(true);
    const touchTarget = async () => {
      const range = await safeTodoRange();
      if (range === null) {
        throw new Error("Touch destination is outside the safe viewport band");
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: (range.left + range.right) / 2,
            y: Math.max(80, range.rect.y + 80),
          },
        ],
      });
    };
    // Leave the autoscroll edge, let the board come to a full stop, then re-aim
    // inside the clamped non-autoscroll band and wait two still frames before
    // releasing so `over` stays on Todo through `touchEnd`.
    await touchTarget();
    await waitForBoardStill();
    await touchTarget();
    await waitForBoardStill();
    await expect(page.locator('[id^="DndLiveRegion"]')).toContainText(
      "over Todo",
    );
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
  }
  const response = await saved;
  expect(response.ok()).toBe(true);
  await expect(target).toContainText(title);
  await page.reload();
  await expect(target).toContainText(title);
});

test("creates an issue, comments, votes, attaches and retains edit history", async ({
  page,
}, info) => {
  await page.goto("/issues");
  const title = `Acceptance ${info.project.name} ${String(Date.now())}`;
  // The shortcut handler and create dialog depend on the mounted shell and
  // its bootstrap data. The enabled button is the visible write-ready state.
  const newIssue = page
    .getByRole("button", { name: "New issue", exact: true })
    .last();
  await expect(newIssue).toBeEnabled();
  if (info.project.name === "desktop") await page.keyboard.press("c");
  else await newIssue.click();
  await page.getByLabel("Issue title", { exact: true }).fill(title);
  await page
    .getByPlaceholder("Add a description…")
    .fill("## Expected behavior\nA reproducible acceptance case.");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(page).toHaveURL(/\/issues\/AI-\d+$/u);
  // The layout now outlives navigation, so the closing dialog and the new
  // issue page can coexist for a frame; both label a field "Issue title".
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Issue title", { exact: true })).toHaveValue(
    title,
  );
  await choose(page.getByLabel("Status", { exact: true }), "In progress");
  await expect(page.getByLabel("Status", { exact: true })).toHaveAttribute(
    "data-value",
    "In progress",
  );
  await page.getByRole("button", { name: "0 votes", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "1 vote", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByPlaceholder("Leave a comment…")
    .fill("Verified with a screenshot and a fresh session.");
  await page
    .locator('input[type="file"]')
    .last()
    .setInputFiles({
      name: "acceptance.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Acceptance attachment"),
    });
  await expect(page.getByPlaceholder("Leave a comment…")).toHaveValue(
    /acceptance\.txt/u,
  );
  const commentSaved = page.waitForResponse(
    (response) =>
      response.url().includes("comments.create") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const commentResponse = await commentSaved;
  expect(commentResponse.ok()).toBe(true);
  await expect(
    page
      .getByText("Verified with a screenshot and a fresh session.", {
        exact: false,
      })
      .first(),
  ).toBeVisible();
  await page.reload();
  await expect(page.locator(".comment")).toContainText(
    "Verified with a screenshot and a fresh session.",
  );
  await expect(
    page
      .locator(".comment")
      .getByRole("link", { name: "acceptance.txt", exact: true }),
  ).toHaveAttribute("href", /\/attachments\//u);
  await expect(page.getByLabel("Status", { exact: true })).toHaveAttribute(
    "data-value",
    "In progress",
  );
  await expect(
    page.getByRole("button", { name: "1 vote", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Edit history", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("updated");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.screenshot({
    path: test.info().outputPath(`detail-${info.project.name}.png`),
    fullPage: true,
  });
});

test("palette searches typos, list peeks, themes and mobile layout work", async ({
  page,
}, info) => {
  await page.goto("/issues");
  // The palette requires the mounted shell and its bootstrap data.
  await expect(
    page.getByRole("button", { name: "New issue", exact: true }).last(),
  ).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("Search issues and commands").fill("reconciliaton");
  await expect(page.getByRole("dialog")).toContainText(
    "Investigate worker restart during reconciliation",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Issue title", { exact: true })).toHaveValue(
    "Investigate worker restart during reconciliation",
  );
  await page.goto("/settings");
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Specs keep adding issues and the list renders only the rows near the
  // viewport. No spec assigns a project, so a project keeps this list to
  // the seeded issues.
  await page.goto("/issues?project=toolkit");
  await page.screenshot({
    path: test.info().outputPath(`list-dark-${info.project.name}.png`),
    fullPage: true,
  });
  await page
    .getByRole("link", { name: /Polish the issue creation flow/u })
    .click();
  await expect(page).toHaveURL(/\?project=toolkit&peek=AI-1$/u);
  await expect(page.getByRole("dialog")).toContainText("AI-1");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  const overflow = await page.evaluate(
    () =>
      globalThis.document.documentElement.scrollWidth > globalThis.innerWidth,
  );
  expect(overflow).toBe(false);
});

test("board drag persists after reload", async ({ page }, info) => {
  const title = `Board ${info.project.name} ${String(Date.now())}`;
  const { card, target, handle } = await prepareBoard(page, title);
  const origin = await handle.boundingBox();
  const destination = await target.boundingBox();
  if (origin === null || destination === null)
    throw new Error("Board drag targets are not visible");
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes("issues.move") &&
      response.request().method() === "POST",
  );
  if (info.project.name === "mobile") {
    await moveBoardCardWithKeyboard(page, { card, target, handle });
  } else {
    await page.mouse.move(
      origin.x + origin.width / 2,
      origin.y + origin.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(destination.x + 100, destination.y + 100, {
      steps: 15,
    });
    await page.mouse.up();
  }
  const response = await saved;
  expect(response.ok()).toBe(true);
  await expect(target).toContainText(title);
  await page.reload();
  await expect(target).toContainText(title);
  await page.screenshot({
    path: test.info().outputPath("board-desktop.png"),
    fullPage: true,
  });
});
