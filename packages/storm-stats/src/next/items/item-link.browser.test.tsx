import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import { GameItemLink, gameItemName } from "./item-link.tsx";

test("an item is shown by the game's name, with its picture", async () => {
  expect(gameItemName("oak_log")).toBe("Oak Log");
  expect(gameItemName("sample_item")).toBe("Sample item");
  await openSite("/economy", { part: <GameItemLink id="oak_log" /> });
  const link = page.getByRole("link", { name: "Oak Log" });
  await expect.element(link).toHaveAttribute("href", "/items/oak_log");
  expect(link.element().querySelector(".itemsIcon")).not.toBeNull();
});
