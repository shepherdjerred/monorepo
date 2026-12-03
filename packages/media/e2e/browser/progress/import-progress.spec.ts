import { expect } from "@playwright/test";
import { FEATURED } from "#testing/fixture-api/fixtures/titles.ts";
import { list } from "#e2e/browser/home-page.ts";
import { inScenario, openSettled, test } from "#e2e/browser/support.ts";

test("a blocked upgrade stays visible at Home and on Manage while the current version is playable", async ({
  page,
}) => {
  const movie = FEATURED.movie;
  await inScenario(page, "movie-import-blocked");
  await openSettled(page, "owner", "/");

  const row = list(page, "On the way")
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { name: movie.title, exact: true }),
    });
  await expect(row.getByText("Import blocked", { exact: true })).toBeVisible();
  await expect(row).toContainText("A staging file needs recovery.");
  await expect(row).not.toContainText("Downloading");

  await openSettled(page, "owner", `/media/${movie.id}?view=manage`);
  const now = page.getByRole("region", { name: "What is happening now" });
  await expect(now).toContainText(
    "Your current version is ready to watch in Plex.",
  );
  await expect(now).toContainText("Import blocked");
  await expect(now).toContainText("A staging file needs recovery.");
  await expect(now).toContainText("Download complete");
  await expect(now).not.toContainText("42%");
  await expect(now).toContainText("Acquisition history");
  await expect(now).not.toContainText(/upgrade in progress/iu);
});
