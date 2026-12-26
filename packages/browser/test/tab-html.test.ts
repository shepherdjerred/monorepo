import { describe, expect, it } from "vitest";
import { readHtml } from "#core/tab-queries.ts";

const url = () => "https://example.test/";

describe("readHtml", () => {
  it.each([
    // Playwright's exact texts for a page that navigates during the read.
    "page.content: Unable to retrieve content because the page is navigating and changing the content.",
    "page.content: Execution context was destroyed, most likely because of a navigation",
  ])("answers page_replaced, which callers retry: %s", async (message) => {
    const cause = new Error(message);
    await expect(
      readHtml({ url, content: () => Promise.reject(cause) }),
    ).rejects.toMatchObject({ code: "page_replaced", status: 409, cause });
  });

  it("keeps any other failure as it is", async () => {
    const failure = new Error("Target crashed");
    await expect(
      readHtml({ url, content: () => Promise.reject(failure) }),
    ).rejects.toBe(failure);
  });
});
