/**
 * End-to-end coverage for the Artifacts editorial reader overhaul:
 * single-artifact auto-focus redirect, admonitions, KaTeX math, Mermaid <br/>
 * rendering + zoom lightbox, Shiki syntax highlighting, empty code blocks,
 * source-file preview, and standalone `.mmd` pan/zoom.
 */
import { expect, test } from "@playwright/test";
import {
  commentWithMode,
  createTempFixtureDir,
  enterCommentMode,
  openFocused,
  resetAndSeed,
} from "./review-setup.ts";
import { publishFixture } from "./seed.ts";

let tempDir: Awaited<ReturnType<typeof createTempFixtureDir>>;

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(120_000);
  await resetAndSeed(baseURL);
  tempDir = await createTempFixtureDir("artifacts-reader-e2e-");
});

test.afterAll(async () => {
  await tempDir.cleanup();
});

test.describe("artifacts reader overhaul @desktop", () => {
  test("renders Mermaid <br/> labels, zoom lightbox, admonitions, Shiki code, empty blocks, and KaTeX math", async ({
    context,
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const richPath = await tempDir.write(
      "rich-plan.md",
      [
        "# Media Overhaul Plan",
        "",
        "Overlaps Train $N + 1$ with Train $N$.",
        "",
        "## Review Notes",
        "",
        "> [!IMPORTANT]",
        "> **Batched scoring:** One call per release batch.",
        "",
        ":::warning[Schema Pruning]",
        "Drops legacy proof tables.",
        ":::",
        "",
        "## Architecture",
        "",
        "```mermaid",
        "flowchart LR",
        '  A["Client<br/>Browser"] --> B["Server<br/>API"]',
        "```",
        "",
        "## Code",
        "",
        "```ts",
        "const threshold = 0.8; // score cutoff",
        "```",
        "",
        "```ts",
        "```",
      ].join("\n"),
    );
    const published = await publishFixture(baseURL, {
      board: "rich-plan-single",
      title: "Rich Plan",
      entryPath: "rich-plan.md",
      files: [
        {
          path: "rich-plan.md",
          absPath: richPath,
          mediaType: "text/markdown",
        },
      ],
    });

    await page.goto("/b/rich-plan-single");
    await expect(page).toHaveURL(
      new RegExp(`/a/${published.artifactId}$`, "u"),
    );
    await expect(
      page.getByTestId("floating-nav").getByRole("heading", { level: 1 }),
    ).toBeVisible();
    // The default board URL redirects on this page. Exercise the explicit
    // canvas entry on a separate page so WebKit cannot race the redirect.
    const canvasPage = await context.newPage();
    try {
      await canvasPage.goto("/b/rich-plan-single?view=canvas");
      await expect(canvasPage).toHaveURL(
        /\/b\/rich-plan-single\?view=canvas$/u,
      );
      await expect(canvasPage.getByTestId("canvas-viewport")).toBeVisible();
      await expect(
        canvasPage.getByTestId("canvas-frame").first(),
      ).toBeVisible();
    } finally {
      await canvasPage.close();
    }

    await expect(page.getByTestId("callout-important")).toContainText(
      "Batched scoring",
    );
    await expect(page.getByTestId("callout-warning")).toContainText(
      "Schema Pruning",
    );
    await expect(page.locator("article.ar-md .katex").first()).toBeVisible();

    const diagram = page.getByTestId("markdown-mermaid");
    await expect(diagram.locator("svg")).toBeVisible();
    await expect(diagram.locator("svg")).toContainText("Client");

    await page.getByTestId("mermaid-zoom-btn").click();
    const lightbox = page.getByTestId("diagram-lightbox");
    await expect(lightbox).toBeVisible();
    await lightbox.getByRole("button", { name: "Zoom in" }).click();
    await expect(page.getByTestId("lightbox-zoom-readout")).not.toHaveText(
      "100%",
    );
    await page.keyboard.press("Escape");
    await expect(lightbox).not.toBeVisible();

    const codeBlock = page.getByTestId("code-block").first();
    await expect(codeBlock.locator(".ar-tok-kw").first()).toBeVisible();
    await expect(page.getByTestId("code-block-empty")).toBeVisible();

    await enterCommentMode(page);
    const diagBox = await diagram.boundingBox();
    if (diagBox === null) throw new Error("diagram has no box");
    await page.mouse.click(
      diagBox.x + diagBox.width / 2,
      diagBox.y + diagBox.height / 2,
    );
    await expect(lightbox).not.toBeVisible();
    await commentWithMode(page, "Check node label");
    await expect(page.getByTestId("pin")).toHaveCount(1);
  });

  test("previews source files with syntax highlighting and renders standalone .mmd with zoom", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const tsPath = await tempDir.write(
      "matcher.ts",
      'export function matchRelease(title: string): boolean {\n  return title.includes("1080p");\n}\n',
    );
    const sourcePub = await publishFixture(baseURL, {
      board: "source-preview-test",
      title: "matcher.ts",
      entryPath: "matcher.ts",
      files: [
        {
          path: "matcher.ts",
          absPath: tsPath,
          mediaType: "application/octet-stream",
        },
      ],
    });
    await openFocused(page, sourcePub.artifactId);
    const preview = page.getByTestId("file-preview");
    await expect(preview).toBeVisible();
    await expect(preview.locator(".ar-tok-kw").first()).toBeVisible();

    const mmdPath = await tempDir.write(
      "flow.mmd",
      'flowchart LR\n  A["Start<br/>v1"] --> B["Finish"]\n',
    );
    const mmdPub = await publishFixture(baseURL, {
      board: "standalone-mermaid-test",
      title: "Flow Diagram",
      entryPath: "flow.mmd",
      files: [
        {
          path: "flow.mmd",
          absPath: mmdPath,
          mediaType: "text/vnd.mermaid",
        },
      ],
    });
    await openFocused(page, mmdPub.artifactId);
    const iframe = page.locator("iframe.ar-frame");
    await expect(iframe).toBeVisible();
    const frame = page.frameLocator("iframe.ar-frame");
    await expect(frame.locator("#diagram svg")).toBeVisible();
    await expect(frame.locator("#zoom-controls")).toBeVisible();
    // Viewport width presets are hidden for diagrams (only shown on web demos with a viewport).
    await expect(
      page.getByRole("radiogroup", { name: "Viewport width" }),
    ).toHaveCount(0);
  });
});

test.describe("markdown text-selection comments @desktop", () => {
  test("selecting text in Markdown opens a Comment button, renders a non-mutating highlight, and shows the quote", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const doc = `# Design Proposal

We should replace the stacked floating controls with a single flush bottom dock so prose is never covered.

Second paragraph for context.
`;
    const mdPath = await tempDir.write("selection-comments.md", doc);
    const published = await publishFixture(baseURL, {
      board: "text-selection-test",
      title: "Design Proposal",
      entryPath: "proposal.md",
      files: [
        { path: "proposal.md", absPath: mdPath, mediaType: "text/markdown" },
      ],
    });

    await openFocused(page, published.artifactId);
    const paragraph = page
      .locator(".ar-md p")
      .filter({ hasText: "single flush bottom dock" });
    await expect(paragraph).toBeVisible();

    // Select a phrase inside the paragraph via DOM Range + mouseup.
    await paragraph.evaluate((el) => {
      const textNode = el.firstChild;
      if (textNode === null || textNode.nodeType !== Node.TEXT_NODE) {
        throw new Error("expected text node");
      }
      const content = textNode.textContent ?? "";
      const start = content.indexOf("single flush bottom dock");
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, start + "single flush bottom dock".length);
      const selection = globalThis.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });

    const commentBtn = page.getByTestId("selection-comment-btn");
    await expect(commentBtn).toBeVisible();
    await commentBtn.click();

    const composer = page.getByTestId("placement-composer");
    await expect(composer).toBeVisible();
    await composer.getByRole("textbox").fill("Love this direction");
    await composer.getByRole("button", { name: "Comment" }).click();

    await expect(page.getByTestId("thread-quote")).toContainText(
      "single flush bottom dock",
    );
    await expect(page.getByTestId("text-highlight").first()).toBeVisible();

    // Highlight survives a reload and selects the thread when clicked.
    await page.reload();
    const highlight = page.getByTestId("text-highlight").first();
    await expect(highlight).toBeVisible();
    await highlight.click();
    await expect(
      page.getByTestId("thread").filter({ hasText: "Love this direction" }),
    ).toHaveAttribute("data-selected", "true");
  });
});
