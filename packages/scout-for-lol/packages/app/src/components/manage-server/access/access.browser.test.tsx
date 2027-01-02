import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as stories from "#src/components/manage-server/access/access.stories.tsx";

const { Changing, ReadOnly } = composeStories(stories, preview);

afterEach(async () => {
  await cleanup();
});

test("opens a person's access to change or remove it", async () => {
  const screen = await render(<Changing />);
  await screen
    .getByRole("button", { name: "Change Oakheart’s access" })
    .click();
  await expect
    .element(screen.getByRole("button", { name: "Remove access" }))
    .toBeVisible();
});

test("offers no change to someone who may only look", async () => {
  const screen = await render(<ReadOnly />);
  await expect
    .element(screen.getByRole("list", { name: "People" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Change .* access$/ }))
    .not.toBeInTheDocument();
});
