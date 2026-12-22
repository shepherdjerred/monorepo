import { describe, expect, test } from "vitest";
import { herdrLabelMetadataFields } from "#lib/agent/herdr/labels.ts";

describe("herdrLabelMetadataFields", () => {
  test("parses agent.initiator, agent.origin, and agent.issue alongside existing labels", () => {
    expect(
      herdrLabelMetadataFields({
        "herdr.agent-name": "Builder",
        "agent.task": "Ship vitals",
        "herdr.pinned": "true",
        "herdr.status-override": "idle|ok|0|0",
        "agent.initiator": "Machine",
        "agent.origin": " human ",
        "agent.issue": "  AI-42  ",
      }),
    ).toEqual({
      herdrAgentName: "Builder",
      herdrTask: "Ship vitals",
      herdrPinned: true,
      herdrStatusOverride: "idle",
      herdrInitiator: "machine",
      herdrOriginInitiator: "human",
      herdrIssue: "AI-42",
    });
  });

  test("supports alphanumeric team prefixes in agent.issue", () => {
    expect(herdrLabelMetadataFields({ "agent.issue": "SJ2-109" })).toEqual({
      herdrIssue: "SJ2-109",
    });
  });

  test("ignores invalid initiator, origin, and issue labels", () => {
    expect(
      herdrLabelMetadataFields({
        "agent.initiator": "bot",
        "agent.origin": "",
        "agent.issue": "ai-42",
      }),
    ).toEqual({});

    for (const invalidIssue of [
      "",
      "   ",
      "AI-0",
      "AI-01",
      "123-4",
      "AI",
      "AI-",
      "AI-42-1",
      "ai-1",
      `${"A".repeat(63)}-1`,
    ]) {
      expect(herdrLabelMetadataFields({ "agent.issue": invalidIssue })).toEqual(
        {},
      );
    }
  });

  test("returns empty object when labels are undefined", () => {
    expect(herdrLabelMetadataFields(undefined)).toEqual({});
  });
});
