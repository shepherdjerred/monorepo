import { describe, expect, test } from "vitest";
import {
  parseSkillFrontmatter,
  stripInlineMarkdown,
} from "#src/features/brain/frontmatter.ts";

describe("parseSkillFrontmatter", () => {
  test("parses and strips leading YAML frontmatter with inline platforms list", () => {
    const md = [
      "---",
      "name: browser-vault-guide",
      "description: Stealth workflow: handles logins and approvals cleanly.",
      "version: 1.2.0",
      "platforms: [macos]",
      "---",
      "",
      "# Browser Vault Guide",
      "",
      "Use the vault helper before logging in.",
    ].join("\n");

    expect(parseSkillFrontmatter(md)).toEqual({
      meta: {
        name: "browser-vault-guide",
        description: "Stealth workflow: handles logins and approvals cleanly.",
        version: "1.2.0",
        platforms: ["macos"],
      },
      body: "# Browser Vault Guide\n\nUse the vault helper before logging in.",
    });
  });

  test("parses folded, literal, and indented multi-line descriptions plus block platforms", () => {
    const folded = [
      "---",
      'name: "Interactive Visualizer"',
      "description: >-",
      "  Build responsive HTML visualizers",
      "  with crisp editorial typography.",
      "version: '2.0'",
      "platforms:",
      "  - macos",
      "  - linux",
      "---",
      "",
      "Body starts here.",
    ].join("\n");

    expect(parseSkillFrontmatter(folded)).toEqual({
      meta: {
        name: "Interactive Visualizer",
        description:
          "Build responsive HTML visualizers with crisp editorial typography.",
        version: "2.0",
        platforms: ["macos", "linux"],
      },
      body: "Body starts here.",
    });

    const plainMultiline = [
      "---",
      "name: heartbeat-triage",
      "description: First line of summary",
      "  continued cleanly on line two.",
      "---",
      "Check status.",
    ].join("\n");

    expect(parseSkillFrontmatter(plainMultiline)).toEqual({
      meta: {
        name: "heartbeat-triage",
        description: "First line of summary continued cleanly on line two.",
      },
      body: "Check status.",
    });
  });

  test("returns markdown unchanged when frontmatter is absent", () => {
    const md = "# Plain Skill\n\nNo frontmatter block here.";
    expect(parseSkillFrontmatter(md)).toEqual({
      meta: {},
      body: md,
    });
  });

  test("preserves --- horizontal rules inside the markdown body", () => {
    const withFrontmatter = [
      "---",
      "name: triage",
      "version: 0.4.0",
      "---",
      "",
      "# Section One",
      "",
      "---",
      "",
      "# Section Two",
    ].join("\n");

    expect(parseSkillFrontmatter(withFrontmatter)).toEqual({
      meta: {
        name: "triage",
        version: "0.4.0",
      },
      body: "# Section One\n\n---\n\n# Section Two",
    });

    const withoutFrontmatter = [
      "# Section One",
      "",
      "---",
      "",
      "After rule.",
    ].join("\n");

    expect(parseSkillFrontmatter(withoutFrontmatter)).toEqual({
      meta: {},
      body: withoutFrontmatter,
    });
  });
});

describe("stripInlineMarkdown", () => {
  test("strips bold, italic, inline code, links, and nested emphasis without mangling snake_case", () => {
    expect(
      stripInlineMarkdown(
        "Use **browser_vault_guide** with *fast* `PROACTIVE_PREFERENCES.md` and [**docs**](https://example.com).",
      ),
    ).toBe(
      "Use browser_vault_guide with fast PROACTIVE_PREFERENCES.md and docs.",
    );
  });

  test("handles underscore emphasis, strikethrough, images, and orphaned bold markers", () => {
    expect(
      stripInlineMarkdown(
        "Render _clean_ ~~old~~ ![chart](https://example.com/c.png) previews and `a * b` math.",
      ),
    ).toBe("Render clean old chart previews and a * b math.");
    expect(stripInlineMarkdown("**Interactive Visualizer skill summary")).toBe(
      "Interactive Visualizer skill summary",
    );
  });
});
