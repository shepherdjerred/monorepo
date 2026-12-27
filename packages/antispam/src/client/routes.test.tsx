import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "@shepherdjerred/antispam/router.ts";
import { createAntispamTestElement } from "./test-app.tsx";

async function renderRoute(entry: string): Promise<string> {
  const element = await createAntispamTestElement({
    entry,
    queryClient: createConsoleQueryClient(),
    trpcClient: createConsoleTRPCClient<AppRouter>({
      url: "http://localhost/trpc",
    }),
  });
  return renderToString(element);
}

describe("antispam routes SSR", () => {
  test.each([
    ["/", "Verdicts"],
    ["/?verdict=llm_cold_outreach&actionStatus=shadow_would_move", "Verdicts"],
    ["/rules", "Rules &amp; Policies"],
    ["/aliases", "Aliases &amp; Health"],
  ])("renders %s with ConsoleShell and header", async (path, expectedTitle) => {
    const html = await renderRoute(path);
    expect(html).toContain("ui-shell");
    expect(html).toContain("ui-header");
    expect(html).toContain("Antispam");
    expect(html).toContain(expectedTitle);
  });
});
