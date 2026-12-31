import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { OnboardingChooseExtraStep } from "#src/components/onboarding/onboarding-extras-choice-step.tsx";
import "#src/styles/global.css";

function noop(): void {
  // Inert step callbacks.
}

afterEach(async () => {
  await cleanup();
});

test("long example names stay inside their panel on a phone", async () => {
  await page.viewport(320, 700);
  const screen = await render(
    <OnboardingChooseExtraStep onChoose={noop} onBack={noop} onSkip={noop} />,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Competitions" }))
    .toBeVisible();

  for (const panel of screen.container.querySelectorAll("section")) {
    const edge = panel.getBoundingClientRect().right;
    for (const button of panel.querySelectorAll("button")) {
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    }
  }
});
