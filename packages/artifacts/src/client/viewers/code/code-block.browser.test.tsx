import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/markdown-blocks.css";

import { mountBrowserNode } from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { expect, test, vi } from "vitest";
import { CodeBlock } from "#client/viewers/code-block.tsx";
import { highlightCodeInWorker } from "./shiki-worker-client.ts";

test("the worker highlights code without adding a row after blank lines", async () => {
  const code = 'const value = "ok";\n\nconsole.log(value);';
  const queryClient = new QueryClient();
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={queryClient}>
      <CodeBlock code={code} language="ts" />
    </QueryClientProvider>,
  );
  try {
    await act(async () => {
      await vi.waitFor(
        () => {
          expect(
            queryClient.getQueryState(["artifacts:shiki", "typescript", code])
              ?.status,
          ).toBe("success");
        },
        { timeout: 10_000 },
      );
    });
    const rendered = document.querySelector(".ar-code pre code");
    expect(rendered?.textContent).toBe(code);
    expect(rendered?.querySelector(".ar-tok-kw")?.textContent).toBe("const");
    expect(rendered?.querySelector(".ar-tok-str")?.textContent).toBe('"ok"');
    const lines = [...(rendered?.querySelectorAll(".ar-code-line") ?? [])];
    const numbers = [...document.querySelectorAll(".ar-code-lnum")];
    const codeRows = rowDistance(lines);
    const gutterRows = rowDistance(numbers);
    expect(codeRows).toBeCloseTo(gutterRows, 1);
  } finally {
    await unmount();
    queryClient.clear();
  }
});

test("aborting one highlight leaves concurrent worker requests running", async () => {
  const live = new AbortController();
  const cancelled = new AbortController();
  const typescript = highlightCodeInWorker("let count = 1;", "ts", live.signal);
  const discarded = highlightCodeInWorker(
    "let count = 2;",
    "ts",
    cancelled.signal,
  );
  const json = highlightCodeInWorker('["alpha", 3]', "json", live.signal);
  cancelled.abort();

  await expect(discarded).rejects.toMatchObject({ name: "AbortError" });
  const [tsLines, jsonLines] = await Promise.all([typescript, json]);
  expect(tsLines[0]?.spans.map((span) => span.content).join("")).toBe(
    "let count = 1;",
  );
  expect(jsonLines[0]?.spans.map((span) => span.content).join("")).toBe(
    '["alpha", 3]',
  );
});

function rowDistance(rows: readonly Element[]): number {
  const [first, , third] = rows;
  if (first === undefined || third === undefined) {
    throw new Error("Expected three lines of code");
  }
  return third.getBoundingClientRect().top - first.getBoundingClientRect().top;
}
