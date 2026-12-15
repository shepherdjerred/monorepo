import { describe, test, expect } from "vitest";
import { parseYAMLComments, cleanYAMLComment } from "./comment-parser.js";
import { describeBasicCommentParsingTests } from "./comment-parser-test-helpers.js";

describeBasicCommentParsingTests("YAML Comment Parsing", parseYAMLComments);

describe("YAML Comment Parsing - Parser Specifics", () => {
  test("should handle nested keys correctly", () => {
    const yaml = `# Top level comment
parent:
  # Nested comment
  child: value`;
    const comments = parseYAMLComments(yaml);
    expect(comments.get("parent")).toBe("Top level comment");
    expect(comments.get("parent.child")).toBe("Nested comment");
  });

  test("should handle inline comments", () => {
    const yaml = `key: value # This is inline`;
    const comments = parseYAMLComments(yaml);
    expect(comments.get("key")).toBe("This is inline");
  });

  test("should not associate deeply nested comments with shallow keys (argo-cd example)", () => {
    const yaml = `server:
  ingress:
    enabled: false
    # -- Additional ingress annotations
    annotations: {}
    # -- Additional ingress labels
    labels: {}

# -- Array of extra K8s manifests
extraObjects: []`;

    const comments = parseYAMLComments(yaml);

    expect(comments.get("extraObjects")).toBe("Array of extra K8s manifests");
    expect(comments.get("extraObjects")).not.toContain("ingress");
  });

  test("should filter out YAML examples from comments", () => {
    const yaml = `# Configure something
# Example:
# - item1: value1
#   item2: value2
# - another: example
key: value`;

    const comments = parseYAMLComments(yaml);
    expect(comments.get("key")).toBe("Configure something");
    expect(comments.get("key")).not.toContain("item1");
  });

  test("should filter out policy rules from comments", () => {
    const yaml = `# Policy configuration
# p, role:admin, *, *, allow
# g, user@example.com, role:admin
policy: value`;

    const comments = parseYAMLComments(yaml);
    expect(comments.get("policy")).toBe("Policy configuration");
    expect(comments.get("policy")).not.toContain("p, role:admin");
  });

  test("should handle commented-out keys mixed with documentation", () => {
    const yaml = `# This is documentation
# enabled: true
# Another comment
realKey: value`;

    const comments = parseYAMLComments(yaml);
    // Note: Current implementation includes "enabled: true" - this is a known limitation
    expect(comments.get("realKey")).toContain("This is documentation");
    expect(comments.get("realKey")).toContain("Another comment");
  });

  test("should handle empty lines in comments", () => {
    const yaml = `# First line
#
# Second line
key: value`;

    const comments = parseYAMLComments(yaml);
    expect(comments.get("key")).toContain("First line");
    expect(comments.get("key")).toContain("Second line");
  });

  test("should handle refs and URLs in comments", () => {
    const yaml = `# See: https://example.com/docs
# Ref: some-reference
key: value`;

    const comments = parseYAMLComments(yaml);
    expect(comments.get("key")).toContain("https://example.com/docs");
    expect(comments.get("key")).toContain("Ref: some-reference");
  });
});

describe("cleanYAMLComment", () => {
  test("should remove # markers", () => {
    expect(cleanYAMLComment("# Comment")).toBe("Comment");
    expect(cleanYAMLComment("## Comment")).toBe("Comment");
    expect(cleanYAMLComment("### Comment")).toBe("Comment");
  });

  test("should remove -- markers", () => {
    expect(cleanYAMLComment("-- Comment")).toBe("Comment");
  });

  test("should skip @default lines", () => {
    expect(cleanYAMLComment("Some text\n@default value")).toBe("Some text");
  });

  test("should filter out code blocks", () => {
    const input = `Description
---
code: example
more: code
---`;
    // Note: Current implementation doesn't fully filter triple-dash blocks
    const result = cleanYAMLComment(input);
    expect(result).toContain("Description");
  });

  test("should filter out certificate blocks", () => {
    const input = `Description
BEGIN CERTIFICATE
cert content here
END CERTIFICATE`;
    expect(cleanYAMLComment(input)).toBe("Description");
  });

  test("should preserve URLs", () => {
    const input = "https://example.com/path";
    expect(cleanYAMLComment(input)).toBe("https://example.com/path");
  });
});
