import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { ExploreSuggestionChips } from "#src/components/explore/transcript/explore-suggestion-chips.tsx";
import { TRPCProvider, trpcClient } from "#src/lib/query/trpc.ts";

function renderChips(onSelect = vi.fn()): string {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <ExploreSuggestionChips onSelect={onSelect} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("ExploreSuggestionChips", () => {
  test("keeps the initial suggestions stable between visits", () => {
    expect(renderChips()).toBe(renderChips());
  });

  test("offers the starters and a way to see others", () => {
    const markup = renderChips();
    for (const starter of [
      "Who dies the most?",
      "Our best five",
      "Who wins the most?",
    ])
      expect(markup).toContain(starter);
    expect(markup).toContain('aria-label="Shuffle suggestions"');
  });

  test("renders prompt options including persistent what can you do", () => {
    const markup = renderChips();
    expect(markup).toContain("What can you do?");
  });
});
