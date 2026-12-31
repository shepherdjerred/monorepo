import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/spreadsheet.css";
import "#client/styles/workbook.css";

import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { act, useCallback, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkDirective from "remark-directive";
import { expect, test } from "vitest";
import type { AppRouter } from "@shepherdjerred/artifacts/trpc-contract";
import { TRPCProvider } from "#client/data/api.ts";
import { noop } from "#client/lib/noop.ts";
import { remarkWorkbook } from "#client/viewers/markdown/remark-workbook.ts";
import type { WorkbookView } from "#shared/workbook-procedures.ts";
import { WorkbookGrid } from "./grid.tsx";
import type { CellEdit } from "./grid-model.ts";
import { WorkbookPanel } from "./workbook-panel.tsx";

const ARTIFACT_ID = "6fb442ed-b39a-4973-9786-a22e7130b436";
const SHEET_ID = "c8473107-742f-44d3-aee7-53afbaf22619";

const demoWorkbook: WorkbookView = {
  artifactId: ARTIFACT_ID,
  versionId: "5ae91aef-6724-4dce-abdb-c6079ac92f95",
  revision: 1,
  boardSlug: "fixture",
  title: "Workbook fixture",
  workbook: {
    sheets: [
      { id: SHEET_ID, name: "Costs", rows: [1, 2], columns: [1, 2], cells: [] },
    ],
  },
  inputRequests: [],
  reviewUrl: "https://fixture.example/a/demo",
};

function EmbeddingDocument(): React.JSX.Element {
  const [tick, setTick] = useState(0);
  const onViewChange = useCallback(() => {
    setTick((count) => count + 1);
  }, []);
  return (
    <section data-view-tick={tick}>
      <WorkbookPanel
        view={demoWorkbook}
        path="workbook.json"
        reference={{ artifactId: ARTIFACT_ID, sheet: "Costs", range: "A1:B2" }}
        readOnly={false}
        isPreview={false}
        stale={false}
        threads={[]}
        reload={noop}
        onViewChange={onViewChange}
      />
    </section>
  );
}

test("keeps one embedded grid when the document rerenders with cell comments enabled", async () => {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [httpBatchLink({ url: "https://fixture.example/trpc" })],
  });
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <EmbeddingDocument />
      </TRPCProvider>
    </QueryClientProvider>,
  );
  try {
    await expect
      .poll(
        () =>
          globalThis.document.querySelector("[data-workbook-cell='2:2']")
            ?.textContent,
      )
      .toBe("");
    expect(
      globalThis.document.querySelectorAll(".ar-workbook [role=grid]"),
    ).toHaveLength(1);
  } finally {
    await unmount();
    queryClient.clear();
  }
});

test("passes typed workbook references through the Markdown AST", async () => {
  const unmount = await mountBrowserNode(
    <ReactMarkdown remarkPlugins={[remarkDirective, remarkWorkbook]}>
      {`::workbook[Budget &amp; costs]{artifact="${ARTIFACT_ID}" sheet="2027" range="A1:D8" revision="3"}\n\n::workbook[Bad]{artifact="not-an-id" sheet="2027" range="A1:D8"}`}
    </ReactMarkdown>,
  );
  try {
    const embed = globalThis.document.querySelector<HTMLElement>(
      "[data-workbook-artifact]",
    );
    expect(embed?.dataset["workbookArtifact"]).toBe(ARTIFACT_ID);
    expect(embed?.dataset["workbookSheet"]).toBe("2027");
    expect(embed?.dataset["workbookRange"]).toBe("A1:D8");
    expect(embed?.dataset["workbookRevision"]).toBe("3");
    expect(embed?.textContent).toBe("Budget & costs");
    expect(
      globalThis.document.querySelector("[data-workbook-error]"),
    ).not.toBeNull();
  } finally {
    await unmount();
  }
});

test("keeps grid navigation reachable and prevents partial paste outside requested cells", async () => {
  const edits: CellEdit[] = [];
  const errors: string[] = [];
  const unmount = await mountBrowserNode(
    <div style={{ height: 220, display: "flex" }}>
      <WorkbookGrid
        path="workbook.json"
        sheet="Costs"
        sheetId={ARTIFACT_ID}
        bounds={{ startRow: 1, endRow: 8, startColumn: 1, endColumn: 2 }}
        readCell={(cell) => ({
          editable: cell.column === 1,
          text: "",
          input: "",
          hasComment: false,
        })}
        onChanges={(changes) => {
          edits.push(...changes);
        }}
        onSelection={noop}
        showError={(error) => {
          errors.push(error);
        }}
        onReveal={noop}
        onViewChange={noop}
      />
    </div>,
  );
  try {
    const first = globalThis.document.querySelector<HTMLButtonElement>(
      '[data-workbook-cell="1:1"]',
    );
    if (first === null) throw new Error("Initial grid cell is unavailable");
    expect(first.tabIndex).toBe(0);
    act(() => {
      first.focus();
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    await expect
      .poll(() => globalThis.document.activeElement?.getAttribute("aria-label"))
      .toBe("A2");
    act(() => {
      globalThis.document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(globalThis.document.activeElement?.getAttribute("aria-label")).toBe(
      "Edit A2",
    );
    act(() => {
      globalThis.document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(globalThis.document.activeElement?.getAttribute("aria-label")).toBe(
      "A2",
    );
    const a2 = globalThis.document.activeElement;
    const paste = new DataTransfer();
    paste.setData("text/plain", "12\t20");
    act(() => {
      a2?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: paste, bubbles: true }),
      );
    });
    expect(errors).toEqual(["Paste into a single requested input range."]);
    expect(edits).toEqual([]);
    paste.setData("text/plain", "12\n20");
    act(() => {
      a2?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: paste, bubbles: true }),
      );
    });
    expect(edits).toEqual([
      { row: 2, column: 1, text: "12" },
      { row: 3, column: 1, text: "20" },
    ]);
  } finally {
    await unmount();
  }
});

test("reveals the editable workbook cell targeted by a comment", async () => {
  const workbook = (
    <div style={{ width: 240, height: 180, display: "flex" }}>
      <WorkbookGrid
        path="workbook.json"
        sheet="Costs"
        sheetId={SHEET_ID}
        bounds={{ startRow: 1, endRow: 160, startColumn: 1, endColumn: 8 }}
        readCell={() => ({
          editable: true,
          text: "",
          input: "",
          hasComment: false,
        })}
        reveal={{
          type: "cell",
          path: "workbook.json",
          sheet: "Costs",
          sheetId: SHEET_ID,
          row: 140,
          column: 6,
        }}
        onChanges={noop}
        onSelection={noop}
        showError={noop}
        onReveal={noop}
        onViewChange={noop}
      />
    </div>
  );
  let unmount: (() => Promise<void>) | undefined;
  await act(async () => {
    unmount = await mountBrowserNode(workbook);
  });
  try {
    const grid = globalThis.document.querySelector(".ar-workbook-grid");
    await act(async () => {
      await expect.poll(() => grid?.scrollTop ?? 0).toBeGreaterThan(0);
    });
    await expect
      .poll(
        () => grid?.querySelector('[data-workbook-cell="140:6"]')?.textContent,
      )
      .toBe("");
    expect(grid?.scrollLeft).toBeGreaterThan(0);
  } finally {
    await unmount?.();
  }
});
