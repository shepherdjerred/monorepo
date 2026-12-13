import { expect } from "@playwright/test";
import { test } from "#e2e/browser/support.ts";
import { FEATURED } from "#testing/fixture-api/fixtures/titles.ts";
import { MovieTargetContextV4Schema } from "#shared/movie-editions/lifecycle/public-v4.ts";
import { MovieLifecycleCommandV4Schema } from "#shared/movie-editions/lifecycle/lifecycle-v4.ts";
import { openManage, violations } from "./support.ts";

test("an owner reviews the edition and reconfirms only the displayed Plex identity", async ({
  page,
}) => {
  const id = FEATURED.movie.id;
  const path = `/api/v4/media/${id}/movie-editions/default`;
  const confirmation = "a".repeat(64);
  let submitted = false;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const original = await route.fetch();
      const target = MovieTargetContextV4Schema.parse(await original.json());
      if (target.access !== "detail") throw new Error("Missing owner detail");
      await route.fulfill({
        response: original,
        json: submitted
          ? target
          : {
              ...target,
              allowedActions: [...target.allowedActions, "reconfirm"],
              reconfirmation: confirmation,
            },
      });
    },
  );
  await page.route(`**${path}/actions`, async (route) => {
    const body = MovieLifecycleCommandV4Schema.parse(
      route.request().postDataJSON(),
    );
    expect(body.command).toEqual({ action: "reconfirm", confirmation });
    submitted = true;
    await route.fulfill({
      json: {
        schemaVersion: 4,
        scope: body.scope,
        result: { status: "queued", operationId: crypto.randomUUID() },
        applied: { mediaVersion: 9, targetVersion: 5 },
      },
    });
  });
  await openManage(page, `/media/${id}?view=manage`);
  const panel = page.getByRole("region", { name: "Change an edition" });
  await panel.getByLabel("Movie edition").selectOption("default");
  const button = panel.getByRole("button", { name: "Reconfirm this edition" });
  await expect(button).toHaveAccessibleDescription(/Dune: Part Two/u);
  expect(await violations(page)).toEqual([]);
  await button.press("Enter");
  await expect(panel).toContainText("Edition action accepted");
  await expect(button).toHaveCount(0);
  expect(submitted).toBe(true);
});
