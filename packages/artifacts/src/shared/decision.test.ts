import { describe, expect, test } from "vitest";
import {
  extractMarkdownDecisionBlocks,
  formatDecisionValidationError,
  validateMarkdownDecisionBlocks,
} from "./decision-markdown.ts";
import { parseDecisionBlock } from "./decision.ts";

describe("parseDecisionBlock (required field support)", () => {
  test("accepts required: true and required: false in YAML", () => {
    const result = parseDecisionBlock(`
id: release-signoff
title: Release Sign-Off
fields:
  - name: decision
    label: Proceed?
    type: radio
    required: true
    options:
      - value: yes
        label: Yes
      - value: no
        label: No
  - name: notes
    label: Notes
    type: textarea
    required: false
`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec.id).toBe("release-signoff");
    expect(result.spec.fields[0]?.required).toBe(true);
    expect(result.spec.fields[1]?.required).toBe(false);
  });

  test("accepts required: true and required: false in JSON", () => {
    const result = parseDecisionBlock(
      JSON.stringify({
        title: "Approval",
        fields: [
          {
            name: "owner",
            label: "Owner",
            type: "text",
            required: true,
          },
          {
            name: "comment",
            label: "Comment",
            type: "textarea",
            required: false,
          },
          {
            name: "tag",
            label: "Tag",
            type: "text",
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec.fields[0]?.required).toBe(true);
    expect(result.spec.fields[1]?.required).toBe(false);
    expect(result.spec.fields[2]?.required).toBeUndefined();
  });

  test("rejects non-boolean required values", () => {
    const yamlResult = parseDecisionBlock(`
fields:
  - name: choice
    label: Choice
    type: text
    required: yes
`);
    expect(yamlResult.ok).toBe(false);
    if (!yamlResult.ok) {
      expect(yamlResult.error).toContain("fields.0.required");
    }

    const jsonResult = parseDecisionBlock(
      JSON.stringify({
        fields: [
          { name: "choice", label: "Choice", type: "text", required: "true" },
        ],
      }),
    );
    expect(jsonResult.ok).toBe(false);
  });
});

describe("extractMarkdownDecisionBlocks & validateMarkdownDecisionBlocks", () => {
  test("extracts backtick and tilde decision fences with accurate indices and line numbers", () => {
    const md = [
      "# Plan",
      "",
      "```decision",
      "title: First",
      "fields:",
      "  - name: a",
      "    label: A",
      "```",
      "",
      "Some text.",
      "",
      "~~~DECISION",
      '{"fields":[{"name":"b","label":"B","required":true}]}',
      "~~~",
      "",
      "````decision meta=ignored",
      "fields:",
      "  - name: c",
      "    label: C",
      "````",
    ].join("\n");

    const blocks = extractMarkdownDecisionBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toMatchObject({ index: 1, line: 3 });
    expect(blocks[1]).toMatchObject({ index: 2, line: 12 });
    expect(blocks[2]).toMatchObject({ index: 3, line: 16 });
    expect(validateMarkdownDecisionBlocks(md)).toEqual([]);
  });

  test("does not false-positive on nested fences (````markdown or ~~~markdown containing ```decision)", () => {
    const md = [
      "# Documentation",
      "",
      "Here is how NOT to write a decision block:",
      "",
      "````markdown",
      "```decision",
      "title: Broken example inside docs",
      "unknown_key: should not fail validation",
      "```",
      "````",
      "",
      "~~~markdown",
      "```decision",
      "{invalid json inside tilde fence",
      "```",
      "~~~",
      "",
      "Inline code ```` ```decision``` ```` is ignored too.",
      "",
      "    ```decision",
      "    indented 4-space code block is ignored",
      "    ```",
      "",
      "```decisions",
      "not a decision block language",
      "```",
    ].join("\n");

    expect(extractMarkdownDecisionBlocks(md)).toEqual([]);
    expect(validateMarkdownDecisionBlocks(md)).toEqual([]);
  });

  test("strips up to 3 leading spaces from indented fences per CommonMark", () => {
    const md = [
      "  ```decision",
      "  title: Indented",
      "  fields:",
      "    - name: choice",
      "      label: Choice",
      "      required: true",
      "  ```",
    ].join("\n");

    const blocks = extractMarkdownDecisionBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(validateMarkdownDecisionBlocks(md)).toEqual([]);
  });

  test("validates unclosed decision fences at EOF", () => {
    const md = ["# Unclosed", "", "```decision", "title: Missing fields"].join(
      "\n",
    );
    const errors = validateMarkdownDecisionBlocks(md);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ index: 1, line: 3 });
  });

  test("reports exact file path, block index, line, and validation error", () => {
    const md = [
      "# Review",
      "",
      "```decision",
      "fields:",
      "  - name: ok",
      "    label: Valid block",
      "```",
      "",
      "```decision",
      "fields:",
      "  - name: bad",
      "    label: Broken block",
      "    bogus_key: 123",
      "```",
    ].join("\n");

    const errors = validateMarkdownDecisionBlocks(md);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ index: 2, line: 9 });
    expect(errors[0]?.error).toContain("bogus_key");

    const formatted = formatDecisionValidationError("docs/plan.md", errors);
    expect(formatted).toContain("docs/plan.md");
    expect(formatted).toContain("block #2");
    expect(formatted).toContain("line 9");
    expect(formatted).toContain("bogus_key");
  });
});
