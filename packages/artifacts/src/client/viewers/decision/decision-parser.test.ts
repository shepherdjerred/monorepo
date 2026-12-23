import { describe, expect, test } from "vitest";
import { parseDecisionBlock } from "#shared/decision.ts";

describe("parseDecisionBlock", () => {
  test("parses JSON decision blocks with options and defaults", () => {
    const result = parseDecisionBlock(
      JSON.stringify({
        title: "Rollout Gate",
        description: "Pick how to proceed",
        fields: [
          {
            name: "action",
            label: "Action",
            type: "radio",
            options: [
              { value: "keep", label: "Keep" },
              { value: "drop", label: "Drop" },
            ],
            default: "keep",
          },
          {
            name: "notes",
            label: "Notes",
            type: "textarea",
            placeholder: "Why?",
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec.title).toBe("Rollout Gate");
    expect(result.spec.fields).toHaveLength(2);
    expect(result.spec.fields[0]?.options).toEqual([
      { value: "keep", label: "Keep", description: undefined },
      { value: "drop", label: "Drop", description: undefined },
    ]);
  });

  test("parses clean YAML decision blocks with inline and nested options", () => {
    const result = parseDecisionBlock(`
title: Experiment Decisions
description: Review due experiments below.
fields:
  - name: exp_qos
    label: 1. Enable kubelet MemoryQoS
    type: radio
    options:
      - value: keep
        label: Keep now
        description: All guardrails green
      - value: extend
        label: Extend 7 days
  - name: checks
    label: Follow-ups
    type: checkbox
    options: [promote, file-issue]
  - name: owner_notes
    label: Notes
    type: textarea
    placeholder: Optional context
`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec.title).toBe("Experiment Decisions");
    expect(result.spec.fields).toHaveLength(3);
    expect(result.spec.fields[0]?.options[0]).toEqual({
      value: "keep",
      label: "Keep now",
      description: "All guardrails green",
    });
    expect(result.spec.fields[1]?.options).toEqual([
      { value: "promote", label: "promote" },
      { value: "file-issue", label: "file-issue" },
    ]);
  });

  test("returns readable errors for invalid blocks", () => {
    expect(parseDecisionBlock("").ok).toBe(false);
    expect(parseDecisionBlock("{bad json").ok).toBe(false);
    expect(parseDecisionBlock("title: Missing fields").ok).toBe(false);
  });

  test("rejects reserved prototype keys in field names", () => {
    for (const forbidden of ["__proto__", "constructor", "prototype"]) {
      const jsonResult = parseDecisionBlock(
        JSON.stringify({
          fields: [{ name: forbidden, label: "Bad", type: "text" }],
        }),
      );
      expect(jsonResult.ok).toBe(false);

      const yamlResult = parseDecisionBlock(
        `fields:\n  - name: ${forbidden}\n    label: Bad\n    type: text\n`,
      );
      expect(yamlResult.ok).toBe(false);
    }
  });

  test("rejects duplicate field names within a decision block", () => {
    const result = parseDecisionBlock(
      JSON.stringify({
        fields: [
          { name: "choice", label: "First", type: "text" },
          { name: "choice", label: "Second", type: "text" },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('duplicate field name "choice"');
    }
  });

  test("preserves required boolean flag from YAML and JSON", () => {
    const yaml = parseDecisionBlock(`
fields:
  - name: choice
    label: Required choice
    type: radio
    required: true
    options: [a, b]
  - name: optional_note
    label: Optional note
    required: false
`);
    expect(yaml.ok).toBe(true);
    if (!yaml.ok) return;
    expect(yaml.spec.fields[0]?.required).toBe(true);
    expect(yaml.spec.fields[1]?.required).toBe(false);
  });
});
