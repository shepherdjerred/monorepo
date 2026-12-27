import { describe, expect, test, vi } from "vitest";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
} from "@scout-for-lol/data";
import { resolveAutoSetupAlias } from "#src/discord/setup/setup-persistence.ts";
import {
  buildExcludeAramFilters,
  createSetupSessionStore,
  formatSetupCustomId,
  hasSetupPermission,
  isSetupCustomId,
  parseFriendlyRegion,
  parseSetupCustomId,
  type SetupCustomIdAction,
} from "#src/discord/setup/setup-session.ts";
import { buildWelcomeComponents } from "#src/discord/setup/setup-ui.ts";
import type {
  SetupComponents,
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
  const editReply = vi.fn<
    (options: {
      content: string;
      components?: SetupComponents;
    }) => Promise<void>
  >(() => Promise.resolve());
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

  test("auto modal does not claim tracking in setup channel when account is only tracked in another channel", async () => {
    const otherChannelId = DiscordChannelIdSchema.parse("200000000000000099");
    const deps = makeDeps();
    vi.mocked(deps.trackPlayer).mockResolvedValueOnce({
      kind: "account-already-subscribed",
      existingPlayerAlias: "Faker",
      channelIds: [otherChannelId],
    });

    const modal = makeModal("modal-auto", {
      riotId: "Faker#KR1",
      region: "KR",
    });
    await handleSetupModalSubmit(modal.interaction, deps);

    expect(deps.expandGraph).toHaveBeenCalledTimes(1);
    const session = deps.sessions.get(GUILD_ID, USER_ID);
    expect(session?.addedAliases).toEqual([]);
    expect(session?.seedAccounts).toHaveLength(1);

    const replyArg = vi.mocked(modal.editReply).mock.calls[0]?.[0];
    expect(replyArg?.content).toContain(`<#${otherChannelId}>`);
    expect(replyArg?.content).toContain(`not <#${CHANNEL_ID}>`);
    expect(replyArg?.content).not.toContain(
      `**Tracking in <#${CHANNEL_ID}>:**`,
    );
  });

  test("auto modal records alias when account is already tracked in the setup channel", async () => {
    const deps = makeDeps();
    vi.mocked(deps.trackPlayer).mockResolvedValueOnce({
      kind: "account-already-subscribed",
      existingPlayerAlias: "Faker",
      channelIds: [CHANNEL_ID],
    });

    const modal = makeModal("modal-auto", {
      riotId: "Faker#KR1",
      region: "KR",
    });
    await handleSetupModalSubmit(modal.interaction, deps);

    const session = deps.sessions.get(GUILD_ID, USER_ID);
    expect(session?.addedAliases).toEqual(["Faker"]);
    const replyArg = vi.mocked(modal.editReply).mock.calls[0]?.[0];
    expect(replyArg?.content).toContain(
      `**Tracking in <#${CHANNEL_ID}>:** Faker`,
    );
  });

  test("select menu disambiguates colliding aliases within a single batch and against existing session aliases", async () => {
    const alexNa = LeaguePuuidSchema.parse("alex-na".padEnd(78, "0"));
    const alexEuw = LeaguePuuidSchema.parse("alex-euw".padEnd(78, "0"));
    const deps = makeDeps();
    deps.sessions.set({
      guildId: GUILD_ID,
      userId: USER_ID,
      channelId: CHANNEL_ID,
      seedAccounts: [{ puuid: SEED_PUUID, region: "KOREA", alias: "Faker" }],
      unscannedSeeds: [],
      seenMatchIds: [],
      excludeAram: false,
      addedAliases: ["Faker"],
      lastSuggestions: [
        {
          puuid: alexNa,
          gameName: "Alex",
          tagLine: "NA1",
          riotId: "Alex#NA1",
          suggestedAlias: "Alex",
          region: "AMERICA_NORTH",
          gamesTogether: 4,
          sharedWithCount: 1,
          sharedWithAliases: ["Faker"],
          lastPlayedMs: 1_700_000_000_000,
        },
        {
          puuid: alexEuw,
          gameName: "Alex",
          tagLine: "EUW",
          riotId: "Alex#EUW",
          suggestedAlias: "Alex",
          region: "EU_WEST",
          gamesTogether: 3,
          sharedWithCount: 1,
          sharedWithAliases: ["Faker"],
          lastPlayedMs: 1_700_000_000_000,
        },
      ],
      expiresAt: Date.now() + 60_000,
    });

    const select = makeSelect([alexNa, alexEuw]);
    await handleSetupSelectMenu(select.interaction, deps);

    expect(deps.trackPlayer).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ puuid: alexNa, alias: "Alex#NA1" }),
    );
    expect(deps.trackPlayer).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ puuid: alexEuw, alias: "Alex#EUW" }),
    );
  });
});

describe("resolveAutoSetupAlias", () => {
  test("disambiguates when an existing guild player owns the alias for a different PUUID", async () => {
    const existingPuuid = LeaguePuuidSchema.parse("existing".padEnd(78, "0"));
    const incomingPuuid = LeaguePuuidSchema.parse("incoming".padEnd(78, "0"));
    const existingPlayers = new Map<
      string,
      { accounts: readonly { puuid: typeof existingPuuid }[] }
    >([
      ["Alex", { accounts: [{ puuid: existingPuuid }] }],
      ["Alex#EUW", { accounts: [{ puuid: existingPuuid }] }],
    ]);

    const resolvedSame = await resolveAutoSetupAlias({
      puuid: existingPuuid,
      alias: "Alex",
      gameName: "Alex",
      tagLine: "NA1",
      region: "AMERICA_NORTH",
      findPlayerByAlias: (alias) =>
        Promise.resolve(existingPlayers.get(alias) ?? null),
    });
    expect(resolvedSame).toBe("Alex");

    const resolvedRiotId = await resolveAutoSetupAlias({
      puuid: incomingPuuid,
      alias: "Alex",
      gameName: "Alex",
      tagLine: "NA1",
      region: "AMERICA_NORTH",
      findPlayerByAlias: (alias) =>
        Promise.resolve(existingPlayers.get(alias) ?? null),
    });
    expect(resolvedRiotId).toBe("Alex#NA1");

    const resolvedWithRegion = await resolveAutoSetupAlias({
      puuid: incomingPuuid,
      alias: "Alex",
      gameName: "Alex",
      tagLine: "EUW",
      region: "EU_WEST",
      findPlayerByAlias: (alias) =>
        Promise.resolve(existingPlayers.get(alias) ?? null),
    });
    expect(resolvedWithRegion).toBe("Alex#EUW (EUW)");
  });
});

describe("interactive setup Riot ID formats", () => {
  test("manual modal accepts a Riot ID whose tag line contains a space", async () => {
    const deps = makeDeps();
    vi.mocked(deps.resolvePuuid).mockResolvedValueOnce({
      kind: "ok",
      puuid: SEED_PUUID,
      gameName: "ward raptors lv1",
      tagLine: "i beg",
    });
    const modal = makeModal(
      "modal-manual",
      { riotId: "ward raptors lv1#i beg", region: "EUW", alias: "" },
      [PermissionFlagsBits.ManageChannels],
    );

    await handleSetupModalSubmit(modal.interaction, deps);

    expect(deps.resolvePuuid).toHaveBeenCalledWith(
      { game_name: "ward raptors lv1", tag_line: "i beg" },
      "EU_WEST",
    );
    expect(deps.trackPlayer).toHaveBeenCalledWith(
      expect.objectContaining({
        gameName: "ward raptors lv1",
        tagLine: "i beg",
        alias: "ward raptors lv1",
        region: "EU_WEST",
      }),
    );
  });
});
