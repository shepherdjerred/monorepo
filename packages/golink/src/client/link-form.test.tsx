// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LinkFormDialog, type LinkFormRequest } from "./link-dialogs.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
});

async function open(request: LinkFormRequest) {
  const onSave = vi.fn<(short: string, targetUrl: string) => Promise<void>>(
    () => Promise.resolve(),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  unmounts.push(() => {
    root.unmount();
  });
  await act(async () => {
    root.render(
      <LinkFormDialog
        request={request}
        writesEnabled
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );
  });
  return onSave;
}

function input(name: string): HTMLInputElement {
  const element = document.querySelector<HTMLInputElement>(
    `input[name="${name}"]`,
  );
  if (element === null) throw new Error(`no input ${name}`);
  return element;
}

async function type(name: string, value: string): Promise<void> {
  const element = input(name);
  await act(async () => {
    // The prototype's setter, so React's value tracker sees the change.
    Reflect.set(HTMLInputElement.prototype, "value", value, element);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    element.dispatchEvent(new Event("blur"));
  });
}

async function submit(): Promise<void> {
  const form = document.querySelector("form");
  if (form === null) throw new Error("no form");
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}

function errors(): string[] {
  return [...document.querySelectorAll(".ui-field-error")].map(
    (node) => node.textContent,
  );
}

const CREATE: LinkFormRequest = {
  mode: { kind: "create" },
  short: "",
  target: "",
};

describe("LinkFormDialog", () => {
  test("shows one message per invalid field and does not save", async () => {
    const onSave = await open(CREATE);
    await type("short", "a b");
    await type("targetUrl", "ftp://example.com");
    await submit();
    expect(errors()).toHaveLength(2);
    for (const field of ["short", "targetUrl"]) {
      const wrapper = input(field).closest(".ui-field");
      expect(wrapper?.querySelectorAll(".ui-field-error")).toHaveLength(1);
      expect(wrapper?.querySelector(".ui-field-hint")).toBeNull();
    }
    expect(onSave).not.toHaveBeenCalled();
  });

  test("a valid create saves the normalized values", async () => {
    const onSave = await open(CREATE);
    await type("short", " Grafana ");
    await type("targetUrl", " https://grafana.example.com/ ");
    await submit();
    expect(errors()).toHaveLength(0);
    expect(onSave).toHaveBeenCalledExactlyOnceWith(
      "grafana",
      "https://grafana.example.com/",
    );
  });

  test("edit pre-fills the fields and locks the name", async () => {
    await open({
      mode: { kind: "edit", short: "docs" },
      short: "docs",
      target: "https://docs.example.com/",
    });
    expect(input("short").value).toBe("docs");
    expect(input("short").readOnly).toBe(true);
    expect(input("targetUrl").value).toBe("https://docs.example.com/");
    expect(document.body.textContent).toContain("Edit go/docs");
  });
});
