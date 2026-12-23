import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  agentApi,
  openFocused,
  resetAndSeed,
  sharedFixtures,
} from "./review-setup.ts";
import { publishFixture } from "./seed.ts";

async function writeTemp(name: string, content: string): Promise<string> {
  const { dir } = await sharedFixtures();
  const folder = path.join(dir, "stateful");
  await mkdir(folder, { recursive: true });
  const absPath = path.join(folder, name);
  await writeFile(absPath, content);
  return absPath;
}

test.describe("stateful interactive artifacts @desktop", () => {
  test.beforeEach(async ({ baseURL }) => {
    await resetAndSeed(baseURL);
  });

  test("autosaves HTML <form data-artifacts-state>, survives reload & v2, confirms iframe submit, and wakes agent", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const htmlV1 = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Experiment Decisions</title></head>
<body>
  <h1>Due Experiments</h1>
  <form data-artifacts-state data-artifacts-summary="Weekly experiment signoff">
    <fieldset>
      <legend>1. kubelet MemoryQoS</legend>
      <label><input type="radio" name="exp_qos" value="keep"> Keep now</label>
      <label><input type="radio" name="exp_qos" value="extend"> Extend 7d</label>
    </fieldset>
    <label>Follow-up notes <textarea name="notes" rows="3"></textarea></label>
    <label><input type="checkbox" name="promote_6595"> Promote #6595</label>
    <button type="submit">Send decisions</button>
  </form>
</body>
</html>`;
    const v1Path = await writeTemp("decisions-v1.html", htmlV1);
    const v1 = await publishFixture(baseURL, {
      board: "state-html",
      title: "Experiment Decisions",
      entryPath: "index.html",
      files: [{ path: "index.html", absPath: v1Path, mediaType: "text/html" }],
    });

    await openFocused(page, v1.artifactId);
    // Focused HTML starts interactive without needing "Click to interact"
    await expect(page.getByTestId("artifact-frame")).toHaveJSProperty(
      "inert",
      false,
    );

    const frame = page.frameLocator("[data-testid=artifact-frame]");
    await expect(frame.locator("h1")).toHaveText("Due Experiments");
    await expect(page.getByTestId("artifact-state-bar")).toBeVisible();

    await frame.locator('input[name="exp_qos"][value="keep"]').check();
    await frame.locator('input[name="promote_6595"]').check();
    await frame
      .locator('textarea[name="notes"]')
      .fill("Keep liskov; ship #6595 on prod");

    await expect(page.getByTestId("artifact-state-bar")).toContainText(
      /Draft saved · rev/u,
    );

    // View JSON preview on trusted host bar (also confirms debounced textarea persisted)
    await page.getByRole("button", { name: "View JSON" }).click();
    await expect(page.getByTestId("artifact-state-json")).toContainText(
      '"exp_qos": "keep"',
    );
    await expect(page.getByTestId("artifact-state-json")).toContainText(
      '"promote_6595": true',
    );
    await expect(page.getByTestId("artifact-state-json")).toContainText(
      '"notes": "Keep liskov; ship #6595 on prod"',
    );

    // Reload hydrates every input from PostgreSQL
    await page.reload();
    await expect(
      frame.locator('input[name="exp_qos"][value="keep"]'),
    ).toBeChecked();
    await expect(frame.locator('input[name="promote_6595"]')).toBeChecked();
    await expect(frame.locator('textarea[name="notes"]')).toHaveValue(
      "Keep liskov; ship #6595 on prod",
    );

    // Publish v2 and verify persisted state survives across versions
    const v2Path = await writeTemp(
      "decisions-v2.html",
      htmlV1.replace("Due Experiments", "Due Experiments (Updated)"),
    );
    await publishFixture(baseURL, {
      board: "state-html",
      title: "Experiment Decisions",
      artifactId: v1.artifactId,
      expectedCurrentVersionId: v1.versionId,
      entryPath: "index.html",
      files: [{ path: "index.html", absPath: v2Path, mediaType: "text/html" }],
    });
    await expect(frame.locator("h1")).toHaveText("Due Experiments (Updated)");
    await expect(
      frame.locator('input[name="exp_qos"][value="keep"]'),
    ).toBeChecked();

    // Clicking submit inside the iframe opens the trusted host confirmation dialog
    await frame.getByRole("button", { name: "Send decisions" }).click();
    const modal = page.getByTestId("submit-confirm-modal");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Weekly experiment signoff");
    await modal.getByRole("button", { name: "Submit responses" }).click();
    await expect(modal).toBeHidden();

    // Status reflects submission and a review thread is created & claimable by waiting agent
    await expect(page.getByTestId("artifact-state-bar")).toContainText(
      /Submitted · rev/u,
    );
    await expect(page.getByTestId("thread").first()).toContainText(
      "Weekly experiment signoff",
    );

    const api = agentApi(baseURL);
    const saved = await api.state.get.query({ artifactId: v1.artifactId });
    expect(saved?.data).toMatchObject({
      exp_qos: "keep",
      promote_6595: true,
      notes: "Keep liskov; ship #6595 on prod",
    });
    const claimed = await api.feedback.claim.mutate({
      scope: { type: "artifact", artifactId: v1.artifactId },
    });
    expect(claimed.items).toHaveLength(1);
    expect(claimed.items[0]?.comment.body).toContain('"exp_qos": "keep"');
  });

  test("renders native Markdown ```decision blocks with persistence, reset, and host submit", async ({
    page,
    baseURL,
  }) => {
    if (baseURL === undefined) throw new Error("baseURL is required");
    const doc = `# Weekly Experiment Review

Please record decisions below:

\`\`\`decision
title: Due Experiments
description: Autosaves as you select.
fields:
  - name: liskov_qos
    label: 1. kubelet MemoryQoS on liskov
    type: radio
    required: true
    options:
      - value: keep
        label: Keep now
        description: 109h live, zero OOMs
      - value: extend
        label: Extend 7 days
  - name: checks
    label: Follow-up actions
    type: checkbox
    options: [promote-6595, file-europe-429]
  - name: rationale
    label: Notes
    type: textarea
    required: true
    placeholder: Optional rationale
\`\`\`
`;
    const mdPath = await writeTemp("weekly-review.md", doc);
    const published = await publishFixture(baseURL, {
      board: "state-md",
      title: "Weekly Experiment Review",
      entryPath: "review.md",
      files: [
        { path: "review.md", absPath: mdPath, mediaType: "text/markdown" },
      ],
    });

    await openFocused(page, published.artifactId);
    const card = page.getByTestId("decision-block");
    await expect(card).toBeVisible();
    await expect(card).toContainText("Fields marked * are required.");
    await expect(card.locator('textarea[name="rationale"]')).toHaveAttribute(
      "required",
      "",
    );
    await expect(card.locator('textarea[name="rationale"]')).toHaveAttribute(
      "aria-required",
      "true",
    );
    await expect(card.locator('fieldset[role="radiogroup"]')).toHaveAttribute(
      "aria-required",
      "true",
    );
    await expect(page.getByTestId("artifact-state-bar")).toBeVisible();

    await card.getByLabel(/Keep now/u).check();
    await card.getByLabel("promote-6595").check();
    await card.getByLabel("Notes").fill("Looks great — roll out");
    await card.getByLabel("Notes").blur();

    await expect(page.getByTestId("artifact-state-bar")).toContainText(
      /Draft saved · rev 3/u,
    );

    // Reload preserves selections
    await page.reload();
    await expect(card.getByLabel(/Keep now/u)).toBeChecked();
    await expect(card.getByLabel("promote-6595")).toBeChecked();
    await expect(card.getByLabel("Notes")).toHaveValue(
      "Looks great — roll out",
    );

    // Submit directly from trusted host bar
    await page
      .getByTestId("artifact-state-bar")
      .getByRole("button", { name: "Submit responses" })
      .click();
    await expect(page.getByTestId("artifact-state-bar")).toContainText(
      /Submitted · rev/u,
    );
    await expect(page.getByTestId("thread").first()).toContainText(
      '"liskov_qos": "keep"',
    );

    // Reset clears saved state
    await page
      .getByTestId("artifact-state-bar")
      .getByRole("button", { name: "Reset" })
      .click();
    await expect(page.getByTestId("artifact-state-bar")).toContainText(
      "Autosaves draft",
    );
  });
});
