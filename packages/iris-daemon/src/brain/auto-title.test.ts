import { describe, expect, it } from "vitest";
import {
  buildAutoTitlePrompt,
  sanitizeAutoTitle,
} from "#src/brain/auto-title.ts";
import { resolveToolTitle } from "#src/brain/prompt-builder.ts";

describe("auto-title helpers", () => {
  it("sanitizes quotes, markdown, prefixes, and clamps long titles on word boundaries", () => {
    expect(
      sanitizeAutoTitle('Title: "**Capital One Cash Advance Settlement.**"'),
    ).toBe("Capital One Cash Advance Settlement");
    expect(sanitizeAutoTitle('"New Chat"')).toBeNull();
    expect(sanitizeAutoTitle("   \n  ")).toBeNull();
    const long = sanitizeAutoTitle(
      "Comparing Adaptive Thinking Summaries And Native Web Search Across Providers In Detail",
    );
    expect(long).not.toBeNull();
    expect((long ?? "").length).toBeLessThanOrEqual(56);
    expect(long?.endsWith(" ")).toBe(false);
  });

  it("keeps both head and tail of long pasted emails so trailing questions are preserved", () => {
    const email = `${"Legal settlement header. ".repeat(90)}\n\nDoes this apply to me?`;
    const prompt = buildAutoTitlePrompt(email, []);
    expect(prompt).toContain("Legal settlement header.");
    expect(prompt).toContain("Does this apply to me?");
    expect(prompt).toContain("\n...\n");
  });

  it("handles attachment-only first messages", () => {
    const prompt = buildAutoTitlePrompt("   ", [
      { name: "bloodwork-2026.pdf", mediaType: "application/pdf" },
    ]);
    expect(prompt).toContain("bloodwork-2026.pdf (application/pdf)");
  });

  it("prefers model-provided tool titles and falls back cleanly when blank", () => {
    expect(
      resolveToolTitle(
        "  Start browser session for Capital One. ",
        "Ran bash: SES=...",
      ),
    ).toBe("Start browser session for Capital One");
    expect(resolveToolTitle("   ", "Ran bash: ls")).toBe("Ran bash: ls");
  });
});
