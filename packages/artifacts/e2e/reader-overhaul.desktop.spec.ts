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

    await page.goto("/b/rich-plan-single?view=canvas");
    await expect(page.getByTestId("canvas-viewport")).toBeVisible();

    await openFocused(page, published.artifactId);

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
  });
});
