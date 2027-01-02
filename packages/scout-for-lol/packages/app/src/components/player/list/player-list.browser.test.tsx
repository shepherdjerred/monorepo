import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as stories from "#src/components/player/list/player-list.stories.tsx";

const { Full, ReadOnly } = composeStories(stories, preview);

afterEach(async () => {
  await cleanup();
});

test("search keeps only the names that match", async () => {
  const screen = await render(<Full />);
  await screen
    .getByRole("searchbox", { name: "Search players" })
    .fill("quartz");
  await expect
    .element(screen.getByRole("link", { name: "Open RiverQuartz" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open Vesper" }))
    .not.toBeInTheDocument();
});

test("offers adding a player to someone who may", async () => {
  const screen = await render(<Full />);
  await expect
    .element(screen.getByRole("link", { name: "Add a player" }))
    .toBeVisible();
});

test("hides adding a player from someone who may only look", async () => {
  const screen = await render(<ReadOnly />);
  await expect
    .element(screen.getByRole("link", { name: "Open Vesper" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Add a player" }))
    .not.toBeInTheDocument();
});
