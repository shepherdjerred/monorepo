import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
import "./agents.css";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentsFleetSearch } from "./api.ts";
import { FleetFilterToolbar } from "./fleet-toolbar.tsx";

let root: Root | undefined;
let container: HTMLElement | undefined;

afterEach(() => {
  flushSync(() => {
    root?.unmount();
  });
  container?.remove();
});

function UrlBackedToolbar({
  initial,
  machines,
}: {
  readonly initial: AgentsFleetSearch;
  readonly machines: readonly string[];
}): React.JSX.Element {
  const [search, setSearch] = useState(initial);
  const updates = useRef(0);
  return (
    <>
      <FleetFilterToolbar
        search={search}
        machines={machines}
        initiatorCounts={undefined}
        onUpdateSearch={(patch) => {
          updates.current += 1;
          setSearch((current) => ({ ...current, ...patch }));
        }}
      />
      <output data-updates={updates.current}>
        {JSON.stringify(search.q ?? null)}
      </output>
    </>
  );
}

function find<T extends Element>(selector: string, type: new () => T): T {
  const element = container?.querySelector(selector);
  if (!(element instanceof type))
    throw new TypeError(`${selector} not rendered`);
  return element;
}

function render(
  initial: AgentsFleetSearch,
  machines: readonly string[] = [],
): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => {
    root?.render(<UrlBackedToolbar initial={initial} machines={machines} />);
  });
}

describe("fleet filter toolbar", () => {
  it("accepts a query with spaces and commits it trimmed", async () => {
    render({});
    const field = find('input[type="search"]', HTMLInputElement);
    await userEvent.type(field, "Registry Coordinator ");
    expect(field.value).toBe("Registry Coordinator ");
    const output = find("output", HTMLElement);
    await vi.waitFor(() => {
      expect(output.textContent).toBe('"Registry Coordinator"');
    });
    expect(field.value).toBe("Registry Coordinator ");
    // One reload for the whole phrase, not one for each of its 21 keys.
    expect(Number(output.dataset["updates"])).toBeLessThan(5);
  });

  it("commits what was typed as soon as the field loses focus", async () => {
    render({});
    const field = find('input[type="search"]', HTMLInputElement);
    await userEvent.fill(field, "brim");
    flushSync(() => {
      field.blur();
    });
    expect(find("output", HTMLElement).textContent).toBe('"brim"');
  });

  it("empties the field when the filters are cleared and shows active filter count", async () => {
    render({ q: "brim audit", machine: "macbook" });
    const field = find('input[type="search"]', HTMLInputElement);
    expect(field.value).toBe("brim audit");
    const clearBtn = find(".hub-agents-toolbar > button", HTMLElement);
    expect(clearBtn.textContent).toBe("Clear filters (2)");
    await userEvent.type(field, " x");
    await userEvent.click(clearBtn);
    expect(field.value).toBe("");
    expect(find("output", HTMLElement).textContent).toBe("null");
  });

  it("offers every known machine, other machines in the fleet and the current filter", () => {
    render({ machine: "old-laptop" }, ["studio", "jobs", "studio"]);
    const select = find(
      'select[aria-label="Filter by machine"]',
      HTMLSelectElement,
    );
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All machines",
      "MacBook",
      "Karpathy",
      "Desktop",
      "Jobs",
      "Cluster",
      "studio",
      "old-laptop",
    ]);
    expect(select.value).toBe("old-laptop");
  });
});
