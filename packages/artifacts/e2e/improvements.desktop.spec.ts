/**
 * End-to-end coverage for the Artifacts iteration improvements:
 * inline Mermaid in Markdown, board option switcher, comments panel overflow
 * and collapsible resolved threads, persistent comment mode, scroll
 * preservation + delta flash on live updates, and Markdown Patience diffing.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  agentApi,
  commentWithMode,
  enterCommentMode,
  openFocused,
  resetAndSeed,
} from "./review-setup.ts";
import { publishFixture, type SeededBoards } from "./seed.ts";

let seeded: SeededBoards;
let scratchDir: string;

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(120_000);
  seeded = await resetAndSeed(baseURL);
  scratchDir = await mkdtemp(path.join(tmpdir(), "artifacts-e2e-"));
});

test.afterAll(async () => {
  await rm(scratchDir, { recursive: true, force: true });
});

async function writeTempFile(name: string, content: string): Promise<string> {
  const filePath = path.join(scratchDir, name);
  await Bun.write(filePath, content);
  return filePath;
}

test.describe("artifacts iteration improvements @desktop", () => {
  test("renders fenced mermaid blocks inline inside markdown plans", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const planPath = await writeTempFile(
      "plan-mermaid.md",
      [
        "# Architecture Plan",
        "",
        "Overview before diagram.",
        "",
        "```mermaid",
        "flowchart LR",
        "  A[Client] --> B[Server]",
        "  B --> C[Database]",
        "```",
        "",
        "Conclusion after diagram.",
      ].join("\n"),
    );
    const published = await publishFixture(baseURL, {
      board: "mermaid-plan-test",
      title: "Architecture Plan",
      entryPath: "plan-mermaid.md",
      files: [
        {
          path: "plan-mermaid.md",
          absPath: planPath,
          mediaType: "text/markdown",
        },
      ],
    });

    await openFocused(page, published.artifactId);
    const diagram = page.getByTestId("markdown-mermaid");
    await expect(diagram).toBeVisible();
    await expect(diagram.locator("svg")).toBeVisible();
  });

  test("flips between board options with toolbar buttons and keyboard shortcuts", async ({
    page,
  }) => {
    const [first, second, third] = seeded.concepts;
    if (first === undefined || second === undefined || third === undefined)
      throw new Error("expected 3 seeded concepts");

    await openFocused(page, first.artifactId);
    const switcher = page.getByTestId("option-switcher");
    await expect(switcher).toBeVisible();

    // Click Next to go to Concept B
    await page.getByTestId("next-option").click();
    await expect(page).toHaveURL(new RegExp(`/a/${second.artifactId}$`, "u"));
    await expect(
      page.getByTestId("floating-nav").getByRole("heading", { level: 1 }),
    ).toHaveText("Concept B");

    // Press '.' to go to Concept C
    await page.keyboard.press(".");
    await expect(page).toHaveURL(new RegExp(`/a/${third.artifactId}$`, "u"));
    await expect(
      page.getByTestId("floating-nav").getByRole("heading", { level: 1 }),
    ).toHaveText("Concept C");

    // Press ',' to go back to Concept B
    await page.keyboard.press(",");
    await expect(page).toHaveURL(new RegExp(`/a/${second.artifactId}$`, "u"));
    await expect(
      page.getByTestId("floating-nav").getByRole("heading", { level: 1 }),
    ).toHaveText("Concept B");

    // Click Prev to go back to Concept A
    await page.getByTestId("prev-option").click();
    await expect(page).toHaveURL(new RegExp(`/a/${first.artifactId}$`, "u"));
    await expect(
      page.getByTestId("floating-nav").getByRole("heading", { level: 1 }),
    ).toHaveText("Concept A");
  });

  test("keeps comment mode active across consecutive pins until Esc", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const docPath = await writeTempFile(
      "persistent-comment.md",
      "# Persistent Comment Mode\n\nParagraph one.\n\nParagraph two.\n\nParagraph three.\n",
    );
    const published = await publishFixture(baseURL, {
      board: "persistent-comment-test",
      title: "Persistent Comment Doc",
      entryPath: "persistent-comment.md",
      files: [
        {
          path: "persistent-comment.md",
          absPath: docPath,
          mediaType: "text/markdown",
        },
      ],
    });

    await openFocused(page, published.artifactId);
    await enterCommentMode(page);
    const article = page.locator("article.ar-md");
    const box = await article.boundingBox();
    if (box === null) throw new Error("article has no box");

    // Place first pin
    await page.mouse.click(box.x + 80, box.y + 40);
    await commentWithMode(page, "First consecutive pin");
    await expect(page.getByTestId("pin")).toHaveCount(1);

    // Comment mode stays ON without pressing C again
    await expect(page.getByTestId("comment-mode")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Place second pin immediately
    await page.mouse.click(box.x + 80, box.y + 100);
    await commentWithMode(page, "Second consecutive pin");
    await expect(page.getByTestId("pin")).toHaveCount(2);
    await expect(page.getByTestId("comment-mode")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Escape exits comment mode
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("comment-mode")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  test("renders markdown comments without horizontal overflow and collapses resolved threads", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const docPath = await writeTempFile(
      "overflow-doc.md",
      "# Comments UX\n\nChecking panel width and markdown formatting.\n",
    );
    const published = await publishFixture(baseURL, {
      board: "comments-ux-test",
      title: "Comments UX Doc",
      note: "A very long version note with an_unbroken_identifier_that_used_to_blow_out_the_grid_column_width_beyond_360px",
      entryPath: "overflow-doc.md",
      files: [
        {
          path: "overflow-doc.md",
          absPath: docPath,
          mediaType: "text/markdown",
        },
      ],
    });

    const api = agentApi(baseURL);
    const thread = await api.threads.create.mutate({
      board: "comments-ux-test",
      artifactId: published.artifactId,
      versionId: published.versionId,
      anchor: { type: "general" },
      body: "Can we adjust the XP curve?",
    });
    await api.threads.reply.mutate({
      threadId: thread.id,
      body: "Updated in v2 with **30 min** target and `20*L + L*(L-1)/4 + super_long_formula_token_without_spaces`:\n\n- **Tier 1**: Lv 105\n- **Tier 2**: Lv 378",
      resolve: true,
    });

    await openFocused(page, published.artifactId);
    await page.getByRole("radio", { name: /^Resolved/u }).click();

    // Resolved thread starts collapsed
    const threadCard = page.getByTestId("thread").first();
    await expect(threadCard).toBeVisible();
    const toggle = threadCard.locator("button[aria-expanded]");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Expand it and verify Markdown rendered (strong + code) and zero horizontal overflow
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      threadCard.locator(".ar-comment-body strong").first(),
    ).toHaveText("30 min");
    await expect(
      threadCard.locator(".ar-comment-body code").first(),
    ).toBeVisible();

    const overflow = await page.locator(".ar-panel-body").evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
  });

  test("preserves scroll, flashes delta on live update, and opens unified and split diff", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const paragraphs = Array.from(
      { length: 24 },
      (_, index) =>
        `## Section ${String(index + 1)}\n\nLorem ipsum dolor sit amet, paragraph ${String(index + 1)} with enough text to make the document comfortably scrollable for testing live updates.`,
    );
    const v1Path = await writeTempFile(
      "diff-doc-v1.md",
      paragraphs.join("\n\n"),
    );
    const v1 = await publishFixture(baseURL, {
      board: "doc-diff-test",
      title: "Diff Plan",
      entryPath: "plan.md",
      files: [{ path: "plan.md", absPath: v1Path, mediaType: "text/markdown" }],
    });

    await openFocused(page, v1.artifactId);
    const scroller = page.getByTestId("markdown-scroll");
    await expect(scroller).toContainText("Section 24");

    // Scroll down midway
    const scrolledBefore = await scroller.evaluate((el) => {
      el.scrollTop = 600;
      return el.scrollTop;
    });
    expect(scrolledBefore).toBeGreaterThanOrEqual(500);

    // Publish v2 modifying Section 2 and Section 12
    const updatedParagraphs = [...paragraphs];
    updatedParagraphs[1] =
      "## Section 2\n\nUpdated top section copy with brand-new milestones.";
    updatedParagraphs[11] =
      "## Section 12\n\nUpdated middle section copy with revised rollout targets.";
    const v2Path = await writeTempFile(
      "diff-doc-v2.md",
      updatedParagraphs.join("\n\n"),
    );
    await publishFixture(baseURL, {
      board: "doc-diff-test",
      title: "Diff Plan",
      artifactId: v1.artifactId,
      expectedCurrentVersionId: v1.versionId,
      entryPath: "plan.md",
      files: [{ path: "plan.md", absPath: v2Path, mediaType: "text/markdown" }],
    });

    // Wait for v2 to arrive live without resetting scrollTop to 0
    await expect(scroller).toContainText("revised rollout targets");
    const scrolledAfter = await scroller.evaluate((el) => el.scrollTop);
    expect(scrolledAfter).toBeGreaterThanOrEqual(450);

    // Update toast and diff toggle appear
    await expect(page.getByTestId("update-toast")).toBeVisible();
    await expect(page.getByTestId("diff-toggle")).toBeVisible();

    // Open diff view and check Unified + Split modes
    await page.getByTestId("diff-toggle").click();
    await expect(page.getByTestId("markdown-diff")).toBeVisible();
    await expect(page.locator(".ar-diff-unified")).toBeVisible();
    await expect(page.locator(".ar-diff-stat-add")).toContainText("+");
    await expect(page.locator(".ar-diff-code ins").first()).toBeVisible();

    await page.getByRole("radio", { name: "Split" }).click();
    await expect(page.locator(".ar-diff-split")).toBeVisible();

    // Exit diff back to rendered document
    await page.getByTestId("diff-exit").click();
    await expect(page.getByTestId("markdown-scroll")).toBeVisible();
  });
});
