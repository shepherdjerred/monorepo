import { describe, expect, test, vi } from "vitest";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
} from "@scout-for-lol/data";
import {
  buildExcludeAramFilters,
  buildWelcomeComponents,
  createSetupSessionStore,
  formatSetupCustomId,
  hasSetupPermission,
  isSetupCustomId,
  parseFriendlyRegion,
  parseSetupCustomId,
  type SetupCustomIdAction,
} from "#src/discord/setup/setup-ui.ts";
import type {
  SetupDeps,
  SetupModalInteraction,
  SetupSelectInteraction,
} from "#src/discord/setup/setup-submissions.ts";
import {
  handleSetupButton,
  handleSetupModalSubmit,
  handleSetupSelectMenu,
  type SetupButtonInteraction,
} from "#src/discord/setup/interactive-setup.ts";

const GUILD_ID = DiscordGuildIdSchema.parse("100000000000000001");
const CHANNEL_ID = DiscordChannelIdSchema.parse("200000000000000001");
const USER_ID = DiscordAccountIdSchema.parse("300000000000000001");
const SEED_PUUID = LeaguePuuidSchema.parse("seed-puuid".padEnd(78, "0"));
const FRIEND_PUUID = LeaguePuuidSchema.parse("friend-puuid".padEnd(78, "0"));
const MUTUAL_PUUID = LeaguePuuidSchema.parse("mutual-puuid".padEnd(78, "0"));

function perms(...granted: bigint[]) {
  const set = new Set(granted);
  return { has: (perm: bigint) => set.has(perm) };
}

function makeDeps(): SetupDeps {
  return {
    sessions: createSetupSessionStore({ ttlMs: 15 * 60 * 1000 }),
    resolvePuuid: vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        puuid: SEED_PUUID,
        gameName: "Faker",
        tagLine: "KR1",
      }),
    ),
    trackPlayer: vi.fn((params) =>
      Promise.resolve({
        kind: "created" as const,
        subscription: { id: 1 },
        account: {
          id: 2,
          puuid: params.puuid,
          region: params.region,
          alias: params.alias,
        },
        player: { id: 3, alias: params.alias, accounts: [] },
        isAddingToExistingPlayer: false,
        isFirstSubscription: true,
        warnings: [],
      }),
    ),
    updateFilters: vi.fn(() => Promise.resolve()),
    expandGraph: vi.fn(() =>
      Promise.resolve({
        kind: "ok" as const,
        suggestions: [
          {
            puuid: FRIEND_PUUID,
            gameName: "Oner",
            tagLine: "KR1",
            riotId: "Oner#KR1",
            suggestedAlias: "Oner",
            region: "KOREA" as const,
            gamesTogether: 12,
            sharedWithCount: 1,
            sharedWithAliases: ["Faker"],
            lastPlayedMs: 1_700_000_000_000,
          },
        ],
        scannedMatchIds: ["KR_1001", "KR_1002"],
        newRiotFetches: 2,
        budgetExhausted: false,
      }),
    ),
  };
}

function makeButton(
  action: SetupCustomIdAction,
  granted: bigint[] = [PermissionFlagsBits.ManageGuild],
) {
  const showModal = vi.fn(() => Promise.resolve());
  const reply = vi.fn(() => Promise.resolve());
  const deferUpdate = vi.fn(() => Promise.resolve());
  const editReply = vi.fn(() => Promise.resolve());
  const update = vi.fn(() => Promise.resolve());
  const interaction: SetupButtonInteraction = {
    customId: formatSetupCustomId(action),
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    user: { id: USER_ID },
    memberPermissions: perms(...granted),
    deferred: false,
    replied: false,
    showModal,
    reply,
    deferUpdate,
    editReply,
    update,
  };
  return { interaction, showModal, reply, deferUpdate, editReply, update };
}

function makeModal(
  action: "modal-auto" | "modal-manual",
  values: Record<string, string>,
  granted: bigint[] = [PermissionFlagsBits.ManageGuild],
) {
  const reply = vi.fn(() => Promise.resolve());
  const deferReply = vi.fn(() => Promise.resolve());
  const editReply = vi.fn(() => Promise.resolve());
  const interaction: SetupModalInteraction = {
    customId: formatSetupCustomId(action),
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    user: { id: USER_ID },
    memberPermissions: perms(...granted),
    fields: { getTextInputValue: (id) => values[id] ?? "" },
    reply,
    deferReply,
    editReply,
  };
  return { interaction, reply, deferReply, editReply };
}

function makeSelect(values: string[]) {
  const reply = vi.fn(() => Promise.resolve());
  const deferUpdate = vi.fn(() => Promise.resolve());
  const editReply = vi.fn(() => Promise.resolve());
  const interaction: SetupSelectInteraction = {
    customId: formatSetupCustomId("select"),
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    user: { id: USER_ID },
    memberPermissions: perms(PermissionFlagsBits.ManageGuild),
    values,
    reply,
    deferUpdate,
    editReply,
  };
  return { interaction, reply, deferUpdate, editReply };
}

describe("custom ID helpers & region parser", () => {
  test("formats and parses scout-setup custom IDs well under 100 chars", () => {
    const actions: SetupCustomIdAction[] = [
      "auto",
      "manual",
      "modal-auto",
      "modal-manual",
      "select",
      "scan",
      "toggle-aram",
      "done",
    ];
    for (const action of actions) {
      const id = formatSetupCustomId(action);
      expect(id.length).toBeLessThan(100);
      expect(isSetupCustomId(id)).toBe(true);
      expect(parseSetupCustomId(id)).toBe(action);
    }
    expect(isSetupCustomId("scout:1:publish:abc")).toBe(false);
    expect(parseSetupCustomId("scout-setup:1:unknown")).toBeUndefined();
  });

  test("parses friendly region shorthands and exact RegionSchema values", () => {
    expect(parseFriendlyRegion("EUW")).toBe("EU_WEST");
    expect(parseFriendlyRegion("na")).toBe("AMERICA_NORTH");
    expect(parseFriendlyRegion("EUNE")).toBe("EU_EAST");
    expect(parseFriendlyRegion("KR")).toBe("KOREA");
    expect(parseFriendlyRegion("BR")).toBe("BRAZIL");
    expect(parseFriendlyRegion("LAN")).toBe("LAT_NORTH");
    expect(parseFriendlyRegion("LAS")).toBe("LAT_SOUTH");
    expect(parseFriendlyRegion("OCE")).toBe("OCEANIA");
    expect(parseFriendlyRegion("JP")).toBe("JAPAN");
    expect(parseFriendlyRegion("SG")).toBe("SINGAPORE");
    expect(parseFriendlyRegion("RU")).toBe("RUSSIA");
    expect(parseFriendlyRegion("EU_WEST")).toBe("EU_WEST");
    expect(parseFriendlyRegion("AMERICA_NORTH")).toBe("AMERICA_NORTH");
    expect(parseFriendlyRegion("INVALID")).toBeNull();
  });

  test("buildWelcomeComponents includes Auto, Manual, and Guild Subscriptions Link buttons", () => {
    const rows = buildWelcomeComponents(GUILD_ID);
    expect(rows).toHaveLength(1);
    const json = rows[0]?.toJSON();
    expect(json?.components).toHaveLength(3);
    expect(JSON.stringify(json)).toContain("scout-setup:1:auto");
    expect(JSON.stringify(json)).toContain("scout-setup:1:manual");
    expect(JSON.stringify(json)).toContain(
      `https://scout-for-lol.com/app/g/${GUILD_ID}/subscriptions`,
    );
  });

  test("hasSetupPermission allows Administrator, ManageGuild, or ManageChannels only", () => {
    expect(hasSetupPermission(perms(PermissionFlagsBits.Administrator))).toBe(
      true,
    );
    expect(hasSetupPermission(perms(PermissionFlagsBits.ManageGuild))).toBe(
      true,
    );
    expect(hasSetupPermission(perms(PermissionFlagsBits.ManageChannels))).toBe(
      true,
    );
    expect(hasSetupPermission(perms(PermissionFlagsBits.SendMessages))).toBe(
      false,
    );
    expect(hasSetupPermission(null)).toBe(false);
  });

  test("buildExcludeAramFilters excludes ARAM and ARAM Mayhem queues", () => {
    const spec = buildExcludeAramFilters();
    const queues = spec.filters[0]?.queues ?? [];
    expect(queues).toContain("solo");
    expect(queues).toContain("flex");
    expect(queues).not.toContain("aram");
    expect(queues).not.toContain("aram mayhem");
    expect(queues).not.toContain("classic aram mayhem");
    expect(queues).not.toContain("aram clash");
  });
});

describe("interactive setup flow", () => {
  test("rejects users without Administrator/ManageGuild/ManageChannels", async () => {
    const deps = makeDeps();
    const button = makeButton("auto", [PermissionFlagsBits.SendMessages]);

    await handleSetupButton(button.interaction, deps);
    expect(button.reply).toHaveBeenCalledWith(
      expect.objectContaining({ flags: MessageFlags.Ephemeral }),
    );
    expect(button.showModal).not.toHaveBeenCalled();
  });

  test("runs automatic setup: modal -> select -> toggle ARAM -> scan -> done", async () => {
    const deps = makeDeps();

    const autoBtn = makeButton("auto");
    await handleSetupButton(autoBtn.interaction, deps);
    expect(autoBtn.showModal).toHaveBeenCalledTimes(1);

    const modal = makeModal("modal-auto", {
      riotId: "Faker#KR1",
      region: "KR",
    });
    await handleSetupModalSubmit(modal.interaction, deps);
    expect(deps.trackPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ alias: "Faker", region: "KOREA" }),
    );
    expect(deps.expandGraph).toHaveBeenCalledWith(
      expect.objectContaining({ matchCountPerSeed: 50, seenMatchIds: [] }),
    );

    const select = makeSelect([FRIEND_PUUID]);
    await handleSetupSelectMenu(select.interaction, deps);
    expect(deps.trackPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ alias: "Oner", puuid: FRIEND_PUUID }),
    );

    const aramBtn = makeButton("toggle-aram");
    await handleSetupButton(aramBtn.interaction, deps);
    expect(deps.updateFilters).toHaveBeenCalledWith(
      expect.objectContaining({
        aliases: ["Faker", "Oner"],
        filters: buildExcludeAramFilters(),
      }),
    );

    vi.mocked(deps.expandGraph).mockResolvedValueOnce({
      kind: "ok",
      suggestions: [
        {
          puuid: MUTUAL_PUUID,
          gameName: "Gumayusi",
          tagLine: "KR1",
          riotId: "Gumayusi#KR1",
          suggestedAlias: "Gumayusi",
          region: "KOREA",
          gamesTogether: 9,
          sharedWithCount: 1,
          sharedWithAliases: ["Oner"],
          lastPlayedMs: 1_700_000_005_000,
        },
      ],
      scannedMatchIds: ["KR_1003"],
      newRiotFetches: 1,
      budgetExhausted: false,
    });
    const scanBtn = makeButton("scan");
    await handleSetupButton(scanBtn.interaction, deps);
    expect(deps.expandGraph).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seenMatchIds: ["KR_1001", "KR_1002"],
        seedAccounts: [expect.objectContaining({ puuid: FRIEND_PUUID })],
      }),
    );

    const doneBtn = makeButton("done");
    await handleSetupButton(doneBtn.interaction, deps);
    expect(doneBtn.update).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("Setup complete"),
      }),
    );
    expect(deps.sessions.get(GUILD_ID, USER_ID)).toBeUndefined();
  });

  test("manual modal defaults empty alias to canonical gameName", async () => {
    const deps = makeDeps();
    const modal = makeModal(
      "modal-manual",
      { riotId: "faker#kr1", region: "KR", alias: "" },
      [PermissionFlagsBits.ManageChannels],
    );

    await handleSetupModalSubmit(modal.interaction, deps);

    expect(deps.trackPlayer).toHaveBeenCalledWith(
      expect.objectContaining({
        alias: "Faker",
        region: "KOREA",
        source: "discord:setup-manual",
      }),
    );
    expect(modal.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("/track"),
      }),
    );
  });
});
