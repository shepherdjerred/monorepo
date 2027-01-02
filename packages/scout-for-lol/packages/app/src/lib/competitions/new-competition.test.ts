import { describe, expect, test } from "vitest";
import { CompetitionWriteSchema, PlayerIdSchema } from "@scout-for-lol/data";
import {
  buildNewCompetition,
  competitionChannelGroups,
  startingChannelId,
  COMPETITION_KINDS,
  endDateLimits,
  newCompetitionFormSchema,
  type NewCompetitionValue,
} from "#src/lib/competitions/new-competition.ts";
import { COMPETITION_EXAMPLES } from "#src/lib/onboarding/onboarding-examples.ts";

const CONTEXT = {
  today: "2027-01-01",
  timezone: "America/Los_Angeles",
  canInvite: true,
  canSchedule: true,
};

const BASE: NewCompetitionValue = {
  kind: "climb",
  championId: "",
  playerIds: [],
  endDate: "2027-01-31",
  channelId: "200000000000000005",
};

describe("buildNewCompetition", () => {
  test.each(COMPETITION_KINDS)("%s is a request the server accepts", (kind) => {
    const request = buildNewCompetition(
      { ...BASE, kind, championId: kind === "one-champion" ? "103" : "" },
      CONTEXT,
    );
    expect(CompetitionWriteSchema.safeParse(request).success).toBe(true);
  });

  test("climb ranks LP in Ranked Solo from today through the last day", () => {
    const request = buildNewCompetition(BASE, CONTEXT);
    expect(request).toMatchObject({
      title: "January climb",
      visibility: "SERVER_WIDE",
      maxParticipants: 100,
      gameVariant: "MODERN",
      criteria: {
        type: "MOST_RANK_CLIMB",
        queues: ["solo"],
        aggregation: "MAX",
      },
      dates: {
        type: "FIXED_DATES",
        startDate: new Date("2027-01-01T08:00:00.000Z"),
        endDate: new Date("2027-02-01T07:59:59.999Z"),
      },
      scheduledUpdates: { enabled: true, cronExpression: "0 9 * * *" },
    });
  });

  test("picked people are the roster and others can join", () => {
    const request = buildNewCompetition(
      { ...BASE, playerIds: [PlayerIdSchema.parse(7)] },
      CONTEXT,
    );
    expect(request.visibility).toBe("OPEN");
    expect(request.initialPlayerIds).toEqual([7]);
  });

  test("without invite or schedule permission it enrols and schedules nothing", () => {
    const request = buildNewCompetition(BASE, {
      ...CONTEXT,
      canInvite: false,
      canSchedule: false,
    });
    expect(request.visibility).toBe("OPEN");
    expect(request.initialPlayerIds).toEqual([]);
    expect(request.scheduledUpdates.enabled).toBe(false);
  });

  test("one champion needs a champion", () => {
    const schema = newCompetitionFormSchema(CONTEXT.today);
    expect(schema.safeParse({ ...BASE, kind: "one-champion" }).success).toBe(
      false,
    );
  });

  test("the end date stays within the server's 90 days", () => {
    const schema = newCompetitionFormSchema(CONTEXT.today);
    const { max } = endDateLimits(CONTEXT.today);
    expect(schema.safeParse({ ...BASE, endDate: max }).success).toBe(true);
    expect(schema.safeParse({ ...BASE, endDate: "2027-04-01" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...BASE, endDate: "2026-12-31" }).success).toBe(
      false,
    );
  });

  test("setup offers only kinds the form has", () => {
    for (const example of COMPETITION_EXAMPLES) {
      expect(COMPETITION_KINDS).toContain(example.id);
    }
  });
});

describe("Posts in", () => {
  const channels = [
    { id: "1", name: "announcements", categoryName: "Info" },
    { id: "2", name: "match-reports", categoryName: "Games" },
    { id: "3", name: "flex", categoryName: "Games" },
  ];

  test("starts on a channel Scout already posts in, listed first", () => {
    const used = new Set(["2"]);
    expect(startingChannelId(channels, used, undefined)).toBe("2");
    expect(
      competitionChannelGroups(channels, used, undefined).map(
        (group) => group.label,
      ),
    ).toEqual(["Scout posts here", "Games", "Info"]);
  });

  test("puts the channel picked in setup ahead of the others", () => {
    const used = new Set(["2"]);
    expect(startingChannelId(channels, used, "3")).toBe("3");
    expect(
      competitionChannelGroups(channels, used, "3")[0]?.options.map(
        (option) => option.value,
      ),
    ).toEqual(["3", "2"]);
  });

  test("makes the person pick when Scout posts nowhere yet", () => {
    expect(startingChannelId(channels, new Set(), undefined)).toBe("");
    expect(
      newCompetitionFormSchema(CONTEXT.today).safeParse({
        ...BASE,
        channelId: "",
      }).success,
    ).toBe(false);
  });

  test("uses the only channel there is", () => {
    expect(startingChannelId(channels.slice(0, 1), new Set(), undefined)).toBe(
      "1",
    );
  });
});
