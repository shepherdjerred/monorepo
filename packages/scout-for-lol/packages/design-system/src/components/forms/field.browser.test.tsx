import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as fieldStories from "./field.stories.tsx";

const { SemanticFormStates } = composeStories(fieldStories, preview);

afterEach(async () => {
  await cleanup();
});

test("semantic form examples preserve native browser behavior", async () => {
  await render(<SemanticFormStates />);

  const form = page.getByRole("form", { name: "Semantic form states" });
  const formElement = form.element();
  if (!(formElement instanceof HTMLFormElement)) {
    throw new TypeError("form locator returned a non-form element");
  }

  const titleElement = formElement.querySelector('input[name="title"]');
  const emailElement = formElement.querySelector('input[name="email"]');
  if (
    !(titleElement instanceof HTMLInputElement) ||
    !(emailElement instanceof HTMLInputElement)
  ) {
    throw new TypeError("expected title and email inputs inside form");
  }

  expect(titleElement.getAttribute("required")).toBe("");
  expect(emailElement.getAttribute("type")).toBe("email");
  expect(formElement.checkValidity()).toBe(false);
  expect(titleElement.validationMessage).not.toBe("");

  const invalidField = formElement.querySelector('[aria-invalid="true"]');
  expect(invalidField?.getAttribute("aria-describedby")).toBe(
    "form-zod-invalid-error",
  );
  expect(formElement.querySelectorAll("#form-zod-invalid-error").length).toBe(
    1,
  );

  const disabledInput = formElement.querySelector(
    'input[name="disabled-value"]',
  );
  expect(disabledInput).not.toBeNull();
  if (disabledInput instanceof HTMLInputElement) {
    expect(disabledInput.matches(":disabled")).toBe(true);
  }

  await userEvent.fill(titleElement, "Changed title");
  await userEvent.click(form.getByRole("button", { name: "Reset" }));
  expect(titleElement.value).toBe("");
});
