import { expect, test } from "vitest";
import {
  AdapterCaseSchema,
  CaseIdSchema,
  CreateSchema,
  InboundSchema,
  RequesterMediaContextSchema,
} from "./contract.ts";

test("validates structured context against the selected product", () => {
  const input = {
    product: "media",
    title: "Subtitles drift",
    requester: "Ari",
    body: "At the end of the episode",
    requestId: "report-1",
  };
  expect(
    CreateSchema.parse({
      ...input,
      context: { episode: "4", category: "Subtitles" },
    }).context,
  ).toEqual({
    episode: "4",
    category: "Subtitles",
  });
  expect(
    CreateSchema.safeParse({ ...input, context: { location: "1 2 3" } })
      .success,
  ).toBe(false);
  expect(CreateSchema.safeParse({ ...input, body: " " }).success).toBe(false);
});

test("scopes adapter input and keeps anonymous intake one-way", () => {
  const anonymous = {
    product: "bsk",
    environment: "prod",
    channel: "bsk-web",
    eventId: "42",
    conversationId: "lesson",
    requesterId: null,
    requester: "Anonymous",
    title: "Broken link",
    body: "The next lesson goes to the first one",
  };
  expect(InboundSchema.safeParse(anonymous).success).toBe(true);
  expect(
    InboundSchema.safeParse({ ...anonymous, caseId: "SUP-42" }).success,
  ).toBe(false);
  expect(
    InboundSchema.safeParse({
      ...anonymous,
      product: "scout",
      requesterId: "fixture",
      channel: "github-issue",
    }).success,
  ).toBe(false);
  const invalidScoutIntake = InboundSchema.safeParse({
    ...anonymous,
    product: "scout",
    channel: "scout-web",
    context: { lesson: "fixture" },
  });
  expect(invalidScoutIntake.error?.issues.map(({ path }) => path)).toEqual([
    ["context"],
    ["requesterId"],
  ]);
  expect(
    AdapterCaseSchema.safeParse({ ...anonymous, id: "SUP-42" }).success,
  ).toBe(false);
});

test("keeps the diagnostic reference out of requester Media context", () => {
  const context = {
    mediaId: "media-fixture",
    title: "Fixture series",
    episode: "Season 2, episode 3",
    category: "Subtitles",
  };
  expect(
    RequesterMediaContextSchema.parse({
      ...context,
      diagnosticRef: "private-diagnostic-reference",
      position: "00:40",
    }),
  ).toEqual(context);
});

test("restricts case references to positive PostgreSQL integer keys", () => {
  expect(CaseIdSchema.safeParse("SUP-2147483647").success).toBe(true);
  expect(CaseIdSchema.safeParse("SUP-2147483648").success).toBe(false);
  expect(CaseIdSchema.safeParse("SUP-01").success).toBe(false);
});
