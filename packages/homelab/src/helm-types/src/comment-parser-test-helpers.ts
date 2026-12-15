import { describe, test, expect } from "vitest";

export function describeBasicCommentParsingTests(
  suiteName: string,
  parseComments: (yaml: string) => Map<string, string>,
): void {
  describe(suiteName, () => {
    test("should correctly associate comments with properties at different indent levels (minecraft tty bug)", () => {
      // Real example from minecraft helm chart that was incorrectly associating comments
      const yaml = `    loadBalancerClass:
    loadBalancerIP:
    # loadBalancerSourceRanges: []
    ## Set the externalTrafficPolicy in the Service to either Cluster or Local
    # externalTrafficPolicy: Cluster

  ## set this to false to not have colorized logs
  tty: true

  extraPorts:`;

      const comments = parseComments(yaml);

      // tty should only get its own comment, not the comments from the deeper nested properties
      expect(comments.get("tty")).toBe(
        "set this to false to not have colorized logs",
      );
      expect(comments.get("tty")).not.toContain("loadBalancerSourceRanges");
      expect(comments.get("tty")).not.toContain("externalTrafficPolicy");
    });

    test("should parse single line comments", () => {
      const yaml = `# This is a comment
key: value`;
      const comments = parseComments(yaml);
      expect(comments.get("key")).toBe("This is a comment");
    });

    test("should handle multi-line comments", () => {
      const yaml = `# Line 1
# Line 2
# Line 3
key: value`;
      const comments = parseComments(yaml);
      expect(comments.get("key")).toContain("Line 1");
      expect(comments.get("key")).toContain("Line 2");
      expect(comments.get("key")).toContain("Line 3");
    });

    test("should clean up # and -- markers", () => {
      const yaml = `# -- This is a helm comment
## Another comment
key: value`;
      const comments = parseComments(yaml);
      expect(comments.get("key")).toBe(
        "This is a helm comment\nAnother comment",
      );
    });
  });
}
