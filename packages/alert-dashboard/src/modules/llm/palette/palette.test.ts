import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createFixtureLlmServerModule } from "#modules/llm/fixtures.ts";

import { llmPaletteSearch } from "./palette.ts";

/** Hub's own routes over the fixture gateway; `missing` paths answer 501. */
function serve(missing: (path: string) => boolean = () => false): void {
  const routes = new Hono();
  createFixtureLlmServerModule().register(routes);
  const app = new Hono().route("/api/llm", routes);
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const path = z.string().parse(input);
    return Promise.resolve(
      missing(path)
        ? Response.json({ error: "not available" }, { status: 501 })
        : app.request(path, init),
    );
  });
}

const search = (query: string) =>
  llmPaletteSearch(query, new AbortController().signal);

async function linkOf(
  query: string,
  group: string,
): Promise<string | undefined> {
  const results = await search(query);
  return results.find((result) => result.group === group)?.to;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the LLM palette search", () => {
  it("links straight to each kind of record", async () => {
    serve();
    expect(await linkOf("scout-for-lol", "LLM keys")).toBe(
      "/llm/policies?selected=key%3A11111111-1111-4111-8111-111111111102",
    );
    expect(await linkOf("smart", "LLM aliases")).toBe(
      "/llm/policies?selected=alias%3Asmart",
    );
    expect(await linkOf("opus", "LLM models")).toBe(
      "/llm/models?selected=model%3Aclaude-opus-4-5",
    );
    expect(await linkOf("karpathy", "LLM hosts")).toBe(
      "/llm/fleet?selected=host%3Akarpathy",
    );
    expect(await linkOf("sess-codex", "LLM sessions")).toMatch(
      /^\/llm\/traces\?selected=session%3Asess-codex/u,
    );
  });

  it("keeps what an older gateway still answers", async () => {
    serve((path) => /catalog|fleet|sessions/u.test(path));
    const results = await search("claude");
    const groups = results.map((result) => result.group);
    expect(groups).toContain("LLM aliases");
    expect(groups).not.toContain("LLM models");
  });

  it("fails when nothing answers, instead of finding nothing", async () => {
    serve(() => true);
    await expect(search("claude")).rejects.toThrow("not available");
  });
});
