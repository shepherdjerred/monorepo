import { describe, expect, test } from "bun:test";
import { listStyleCardNames } from "../../../../packages/glitter-context/src/index.ts";
import {
  BRIDGE_MODEL_ID,
  buildBotReplyPrompt,
  cleanModelReply,
  getBridgeModel,
} from "#src/chat-bridge.ts";
import { generateModArtifacts } from "#src/generate-gsc.ts";
import { buildGlitterMod } from "#src/index.ts";
import {
  createRateLimiter,
  parseGamesLogLine,
  selectRespondingBot,
  stripIw4xColors,
} from "#src/log-parser.ts";
import {
  ALL_PERSONAS,
  PAIR_BANTER,
  findPersonaByAlias,
  findPersonaById,
} from "#src/personas.ts";
import { buildRconPacket } from "#src/rcon.ts";
import {
  MAX_IW4X_CHAT_LENGTH,
  MAX_IW4X_CLAN_LENGTH,
  MAX_IW4X_NAME_LENGTH,
  dedupePhrases,
  sanitizeIw4xChatLine,
} from "#src/sanitize.ts";
import {
  GlitterBotPersonaSchema,
  PairBanterSchema,
  SITUATION_CATEGORIES,
} from "#src/schema.ts";

const VALID_MW2_BASE_WEAPONS = new Set([
  "aa12_mp",
  "ak47_mp",
  "at4_mp",
  "aug_mp",
  "barrett_mp",
  "beretta393_mp",
  "beretta_mp",
  "c4_mp",
  "cheytac_mp",
  "claymore_mp",
  "coltanaconda_mp",
  "deserteagle_mp",
  "fal_mp",
  "famas_mp",
  "fn2000_mp",
  "frag_grenade_mp",
  "glock_mp",
  "javelin_mp",
  "kriss_mp",
  "m1014_mp",
  "m16_mp",
  "m21_mp",
  "m240_mp",
  "m4_mp",
  "m79_mp",
  "masada_mp",
  "mg4_mp",
  "model1887_mp",
  "mp5k_mp",
  "p90_mp",
  "pp2000_mp",
  "ranger_mp",
  "riotshield_mp",
  "rpd_mp",
  "rpg_mp",
  "sa80_mp",
  "scar_mp",
  "semtex_mp",
  "spas12_mp",
  "stinger_mp",
  "striker_mp",
  "tavor_mp",
  "throwingknife_mp",
  "tmp_mp",
  "ump45_mp",
  "usp_mp",
  "uzi_mp",
  "wa2000_mp",
]);

describe("glitter bot personas and phrase banks", () => {
  test("covers every style card in @shepherdjerred/glitter-context", () => {
    const styleCardIds = listStyleCardNames();
    const personaIds = ALL_PERSONAS.map((persona) => persona.id).toSorted();
    expect(personaIds).toEqual(styleCardIds);
  });

  test("every persona validates against schema and has rich ASCII-safe phrase banks", () => {
    const seenBotNames = new Set<string>();
    let totalPhrases = 0;

    for (const persona of ALL_PERSONAS) {
      const parsed = GlitterBotPersonaSchema.parse(persona);
      expect(parsed.botName.length).toBeLessThanOrEqual(MAX_IW4X_NAME_LENGTH);
      expect(parsed.clanTag.length).toBeLessThanOrEqual(MAX_IW4X_CLAN_LENGTH);

      const lowerName = parsed.botName.toLocaleLowerCase();
      expect(seenBotNames.has(lowerName)).toBe(false);
      seenBotNames.add(lowerName);

      let personaCount = 0;
      for (const category of SITUATION_CATEGORIES) {
        const lines = parsed.phrases[category];
        expect(lines.length).toBeGreaterThanOrEqual(3);
        const deduped = dedupePhrases(lines);
        expect(deduped.length).toBe(lines.length);
        for (const line of lines) {
          expect(sanitizeIw4xChatLine(line)).toBe(line);
          expect(line.length).toBeLessThanOrEqual(MAX_IW4X_CHAT_LENGTH);
          expect(line.includes("|")).toBe(false);
        }
        personaCount += lines.length;
      }

      expect(personaCount).toBeGreaterThanOrEqual(95);
      totalPhrases += personaCount;
    }

    expect(totalPhrases).toBeGreaterThanOrEqual(1200);
  });

  test("pair banter references valid personas and ASCII-clean lines", () => {
    expect(PAIR_BANTER.length).toBeGreaterThanOrEqual(24);
    let pairLineCount = 0;
    for (const entry of PAIR_BANTER) {
      const parsed = PairBanterSchema.parse(entry);
      expect(findPersonaById(parsed.speakerId)).toBeDefined();
      expect(findPersonaById(parsed.targetId)).toBeDefined();
      for (const line of parsed.lines) {
        expect(sanitizeIw4xChatLine(line)).toBe(line);
        expect(line.includes("|")).toBe(false);
      }
      pairLineCount += parsed.lines.length;
    }
    expect(pairLineCount).toBeGreaterThanOrEqual(70);
  });

  test("every persona loadout references valid MW2 base weapon names", () => {
    for (const persona of ALL_PERSONAS) {
      if (persona.loadout === undefined) {
        continue;
      }
      for (const weapon of [
        ...persona.loadout.primaries,
        ...persona.loadout.secondaries,
        ...persona.loadout.offhands,
      ]) {
        expect(VALID_MW2_BASE_WEAPONS.has(weapon)).toBe(true);
      }
    }
  });
});

describe("GSC and bots.txt generator", () => {
  test("generates deterministic bots.txt, lazy per-category chat files, and GSC source", () => {
    const first = buildGlitterMod();
    const second = generateModArtifacts(ALL_PERSONAS, PAIR_BANTER);
    expect(first).toEqual(second);

    const botLines = first.botsTxt.trim().split("\n");
    expect(botLines).toHaveLength(ALL_PERSONAS.length);
    expect(botLines).toContain("Gex,GLTR");
    expect(botLines).toContain("snipzar,GLTR");
    expect(botLines).toContain("NekoRyan,GLTR");

    for (const persona of ALL_PERSONAS) {
      for (const category of SITUATION_CATEGORIES) {
        const chatFile = first.chatFiles[`${persona.id}__${category}.txt`];
        expect(chatFile).toBeDefined();
        expect(chatFile?.trim().split("\n").length).toBeGreaterThanOrEqual(3);
      }
    }
    const pairFiles = Object.keys(first.chatFiles).filter((name) =>
      name.startsWith("pair__"),
    );
    expect(pairFiles.length).toBeGreaterThanOrEqual(24);
    expect(first.gscSource).toContain("init()");
    expect(first.gscSource).toContain("glitter_say");
    expect(first.gscSource).toContain("scriptdata/glitter_chat/");
    expect(first.gscSource).toContain("fileexists(path)");
    expect(first.gscSource).not.toContain("glitterUsedIndices");
  });
});

describe("sanitizeIw4xChatLine", () => {
  test("strips UTF-8 emojis, normalizes smart quotes, and truncates long lines", () => {
    expect(sanitizeIw4xChatLine("“lock in” 😭 | bro — fr…")).toBe(
      '"lock in" / bro - fr...',
    );
    const longText = "a".repeat(140);
    const truncated = sanitizeIw4xChatLine(longText);
    expect(truncated.length).toBeLessThanOrEqual(MAX_IW4X_CHAT_LENGTH);
    expect(truncated.endsWith("...")).toBe(true);
  });
});

describe("games_mp.log parser and routing", () => {
  test("parses human and bot chat lines and strips color codes", () => {
    expect(stripIw4xColors("^1Gex^7")).toBe("Gex");
    const humanChat = parseGamesLogLine(
      "  3:14 say;0110000100001234;0;^2Jerred;\u{0014}\u{0015}hey gex why are you rushing",
    );
    expect(humanChat).toEqual({
      kind: "chat",
      channel: "say",
      guid: "0110000100001234",
      clientNum: 0,
      playerName: "Jerred",
      isBot: false,
      message: "hey gex why are you rushing",
    });

    const botChat = parseGamesLogLine("  2:49 say;bot3;3;Gex;lock in bro");
    expect(botChat.kind).toBe("chat");
    if (botChat.kind === "chat") {
      expect(botChat.isBot).toBe(true);
    }
  });

  test("routes mentions to matching Glitter persona", () => {
    const matched = selectRespondingBot(
      "hey snipzar nice quickscope",
      ALL_PERSONAS,
    );
    expect(matched?.id).toBe("edward");
    expect(findPersonaByAlias("NekoRyan")?.id).toBe("ryan");
  });

  test("rate limiter enforces per-user and global windows", () => {
    let clock = 10_000;
    const limiter = createRateLimiter({
      perUserMs: 15_000,
      globalMs: 5000,
      now: () => clock,
    });
    expect(limiter.tryAcquire("user1")).toBe(true);
    expect(limiter.tryAcquire("user2")).toBe(false);
    clock += 6000;
    expect(limiter.tryAcquire("user2")).toBe(true);
    expect(limiter.tryAcquire("user1")).toBe(false);
    clock += 10_000;
    expect(limiter.tryAcquire("user1")).toBe(true);
  });
});

describe("RCon and Phase 2 LLM bridge helpers", () => {
  test("frames Quake3/IW4x UDP RCon packets with 0xFFFFFFFF prefix", () => {
    const packet = buildRconPacket("secretpw", 'set glitter_say "Gex|lock in"');
    expect(packet[0]).toBe(0xff);
    expect(packet[1]).toBe(0xff);
    expect(packet[2]).toBe(0xff);
    expect(packet[3]).toBe(0xff);
    const body = new TextDecoder().decode(packet.subarray(4));
    expect(body).toBe('rcon secretpw set glitter_say "Gex|lock in"\n');
  });

  test("resolves gpt-6-luna from catalog and builds prompt context", () => {
    const model = getBridgeModel();
    expect(model.id).toBe(BRIDGE_MODEL_ID);
    const gex = findPersonaById("aaron");
    expect(gex).toBeDefined();
    if (gex !== undefined) {
      const prompt = buildBotReplyPrompt({
        persona: gex,
        speakerName: "Jerred",
        message: "gex stop rushing mid",
        recentHistory: [
          { speaker: "Jerred", text: "gex stop rushing mid", isBot: false },
        ],
      });
      expect(prompt.instructions).toContain("Gex");
      expect(prompt.input).toContain("gex stop rushing mid");
    }
    expect(cleanModelReply('"lock in bro 😭"')).toBe("lock in bro");
  });
});
