import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as stories from "#src/components/manage-server/manage-server.stories.tsx";

const { AddToChannelsPartlyFailed } = composeStories(stories, preview);

afterEach(async () => {
  await cleanup();
});

test("names the channel a partly failed add missed", async () => {
  await render(<AddToChannelsPartlyFailed />);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .element(page.getByText(/#ranked-only: .*not added/))
    .toBeVisible();
});
