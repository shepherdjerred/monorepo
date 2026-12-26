import { describe, expect, test } from "vitest";
import {
  ClassifyRequestSchema,
  ClassifyResponseSchema,
  ClassifyVerdictSchema,
  TriageDraftSchema,
  TriageRequestSchema,
  TriageResponseSchema,
  WelcomeDraftSchema,
  WelcomeRequestSchema,
  WelcomeResponseSchema,
} from "#src/schemas.ts";
import { triageRequestBody } from "./fixtures.ts";

describe("storm-brain schemas", () => {
  test("rejects unknown keys on requests and responses", () => {
    expect(() =>
      ClassifyRequestSchema.parse({
        player: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "Alice" },
        lines: [{ text: "hi", at: "2017-06-01T12:00:00.000Z" }],
        bogus: true,
      }),
    ).toThrow();

    expect(() =>
      ClassifyResponseSchema.parse({
        offense: null,
        confidence: 0,
        label: "clean-chat",
        reasoning: "ordinary chat",
        model: "gpt-5.6-luna",
        costMicros: 3,
        bogus: true,
      }),
    ).toThrow();

    expect(() =>
      TriageResponseSchema.parse({
        priorityId: "normal",
        confidence: 0.8,
        duplicates: [],
        evidence: "x",
        draftReply: "y",
        resolve: false,
        resolutionNote: "",
        model: "gpt-5.6-luna",
        costMicros: 3,
        bogus: true,
      }),
    ).toThrow();
  });

  test("accepts Bedrock players, whose Floodgate IDs are version 0", () => {
    const id = "00000000-0000-0000-0009-01f64f65c7c3";
    const player = { id, name: ".SixteenCharsName" };
    const lines = [{ text: "hi", at: "2017-06-01T12:00:00.000Z" }];
    expect(ClassifyRequestSchema.parse({ player, lines }).player).toEqual(
      player,
    );
    const body = TriageRequestSchema.parse(triageRequestBody());
    const ticket = { ...body.ticket, reporter: id, claimer: id };
    expect(TriageRequestSchema.parse({ ...body, ticket }).ticket.reporter).toBe(
      id,
    );
  });

  test("the brain can only name enforceable offenses", () => {
    expect(() =>
      ClassifyVerdictSchema.parse({
        offense: "other",
        confidence: 0.9,
        label: "x",
        reasoning: "y",
      }),
    ).toThrow();
    const clean = ClassifyVerdictSchema.parse({
      offense: null,
      confidence: 0.1,
      label: "clean-chat",
      reasoning: "ordinary chat",
    });
    expect(clean.offense).toBeNull();
  });

  test("triage uses the ticket priority vocabulary", () => {
    expect(() =>
      TriageDraftSchema.parse({
        priorityId: "high",
        confidence: 0.9,
        duplicates: [],
        evidence: "x",
        draftReply: "y",
        resolve: false,
        resolutionNote: "",
      }),
    ).toThrow();
    expect(TriageRequestSchema.parse(triageRequestBody()).ticket.id).toBe(1);
  });

  test("welcome validates request and response strictly", () => {
    const req = WelcomeRequestSchema.parse({
      player: {
        id: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        name: ".BedrockPlayer",
      },
      onlinePlayers: [],
      isRejoin: true,
      recentWelcomes: [],
    });
    expect(req.player.name).toBe(".BedrockPlayer");
    expect(() =>
      WelcomeRequestSchema.parse({
        player: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "Alice" },
        onlinePlayers: [],
        isRejoin: false,
        recentWelcomes: [],
        bogus: 1,
      }),
    ).toThrow();
    expect(() => WelcomeDraftSchema.parse({ message: "" })).toThrow();
    expect(
      WelcomeResponseSchema.parse({
        message: "hey Alice, welcome to the storm!",
        model: "gpt-6-luna",
        costMicros: 5,
      }).costMicros,
    ).toBe(5);
  });
});
