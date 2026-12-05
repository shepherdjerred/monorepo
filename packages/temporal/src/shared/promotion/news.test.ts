import { Output } from "ai";
import { expect, test } from "vitest";
import { StormNewsDecisionSchema, StormNewsScreeningSchema } from "./news.ts";

const screeningOutput = (commit: string) => ({ commits: [commit] });
const draftOutput = (commit: string) => ({
  reason: "Player-facing change",
  updates: [
    {
      targetId: "pmc-forum",
      title: null,
      body: "We have been working on camp upgrades.",
      commits: [commit],
    },
  ],
});

test("weekly news sends commit IDs as a supported string pattern in both model responses", async () => {
  const responses = await Promise.all([
    Output.object({ schema: StormNewsScreeningSchema }).responseFormat,
    Output.object({ schema: StormNewsDecisionSchema }).responseFormat,
  ]);
  for (const response of responses) {
    const wireSchema = JSON.stringify(response);
    expect(wireSchema).toContain('"pattern":"^[0-9a-fA-F]{40}$"');
    expect(wireSchema).not.toContain('"format":"sha1_hex"');
  }
});

test("weekly news still requires full hexadecimal commit IDs", () => {
  const sha = "a1B2".repeat(10);
  expect(StormNewsScreeningSchema.parse(screeningOutput(sha))).toEqual(
    screeningOutput(sha),
  );
  expect(StormNewsDecisionSchema.parse(draftOutput(sha))).toEqual(
    draftOutput(sha),
  );
  for (const invalid of [sha.slice(0, 39), `g${sha.slice(1)}`, `${sha}\n`]) {
    expect(
      StormNewsScreeningSchema.safeParse(screeningOutput(invalid)).success,
    ).toBe(false);
    expect(
      StormNewsDecisionSchema.safeParse(draftOutput(invalid)).success,
    ).toBe(false);
  }
});
