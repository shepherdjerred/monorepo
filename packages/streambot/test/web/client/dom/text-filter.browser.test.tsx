import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  AUTO_FILTER_DELAY_MS,
  TextFilter,
  type ApplyOptions,
} from "@shepherdjerred/streambot/web/client/library/filters.tsx";
import { advance, hasButton, mount, perform, type Mounted } from "./harness.ts";

let view: Mounted;
let applied: [string, ApplyOptions][];

function filter(value: string, auto: boolean) {
  return (
    <TextFilter
      label="Filter by title"
      placeholder="A title"
      value={value}
      auto={auto}
      onApply={(next, options) => applied.push([next, options])}
    />
  );
}

function input(): HTMLInputElement {
  const found = view.container.querySelector("input");
  if (!(found instanceof HTMLInputElement)) throw new TypeError("No input");
  return found;
}

/** Types `text` into the filter as a person does: the value changes, then React hears `input`. */
async function type(text: string) {
  const field = input();
  await perform(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  applied = [];
});

afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
});

test("an automatic filter applies once typing pauses, then replaces its history entry", async () => {
  view = await mount(filter("", true));
  expect(hasButton(view.container, "Filter")).toBe(false);
  await type("ar");
  await advance(AUTO_FILTER_DELAY_MS - 50);
  expect(applied).toEqual([]);
  await type("arr");
  await advance(AUTO_FILTER_DELAY_MS - 50);
  expect(applied).toEqual([]);
  await advance(50);
  expect(applied).toEqual([["arr", { replace: false }]]);
  await view.rerender(filter("arr", true));
  await type("arri ");
  await advance(AUTO_FILTER_DELAY_MS);
  expect(applied.at(-1)).toEqual(["arri", { replace: true }]);
  await view.rerender(filter("arri", true));
  // The trailing space the viewer is still typing survives the address catching up.
  expect(input().value).toBe("arri ");
});

test("Enter applies at once as its own history entry", async () => {
  view = await mount(filter("", true));
  await type("whip");
  await perform(() => {
    input().form?.requestSubmit();
  });
  expect(applied).toEqual([["whip", { replace: false }]]);
  await view.rerender(filter("whip", true));
  await advance(AUTO_FILTER_DELAY_MS * 2);
  expect(applied).toHaveLength(1);
});

test("a change of address elsewhere replaces the draft without applying", async () => {
  view = await mount(filter("old", true));
  await view.rerender(filter("new", true));
  expect(input().value).toBe("new");
  await advance(AUTO_FILTER_DELAY_MS * 2);
  expect(applied).toEqual([]);
});

test("a manual filter waits for the Filter button", async () => {
  view = await mount(filter("", false));
  expect(hasButton(view.container, "Filter")).toBe(true);
  await type("bear");
  await advance(AUTO_FILTER_DELAY_MS * 4);
  expect(applied).toEqual([]);
});
