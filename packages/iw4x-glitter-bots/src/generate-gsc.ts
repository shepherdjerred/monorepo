import { GSC_RUNTIME_CHAT } from "./gsc/runtime-chat.ts";
import { GSC_RUNTIME_COMBAT } from "./gsc/runtime-combat.ts";
import { GSC_RUNTIME_CORE } from "./gsc/runtime-core.ts";
import { GSC_RUNTIME_MATCH } from "./gsc/runtime-match.ts";
import {
  dedupePhrases,
  escapeGscString,
  sanitizeBotName,
  sanitizeClanTag,
  sanitizeIw4xChatLine,
} from "./sanitize.ts";
import {
  SITUATION_CATEGORIES,
  type GlitterBotPersona,
  type PairBanter,
} from "./schema.ts";

export type GeneratedModArtifacts = {
  botsTxt: string;
  chatFiles: Record<string, string>;
  gscSource: string;
};

type SanitizedPersona = {
  id: string;
  botName: string;
  botNameLower: string;
  clanTag: string;
  persona: GlitterBotPersona;
};

function preparePersonas(
  personas: readonly GlitterBotPersona[],
): SanitizedPersona[] {
  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  const result: SanitizedPersona[] = [];

  for (const persona of personas) {
    const cleanId = sanitizeIw4xChatLine(persona.id).toLocaleLowerCase();
    if (cleanId.length === 0 || seenIds.has(cleanId)) {
      continue;
    }
    const botName = sanitizeBotName(persona.botName);
    const botNameLower = botName.toLocaleLowerCase();
    if (seenNames.has(botNameLower)) {
      continue;
    }
    seenIds.add(cleanId);
    seenNames.add(botNameLower);
    result.push({
      id: cleanId,
      botName,
      botNameLower,
      clanTag: sanitizeClanTag(persona.clanTag),
      persona,
    });
  }

  return result;
}

function buildBotsTxt(personas: readonly SanitizedPersona[]): string {
  const lines = personas.map((entry) =>
    entry.clanTag.length > 0
      ? `${entry.botName},${entry.clanTag}`
      : entry.botName,
  );
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function buildPersonaChatFile(persona: GlitterBotPersona): string {
  const lines: string[] = [];
  for (const category of SITUATION_CATEGORIES) {
    const deduped = dedupePhrases(persona.phrases[category]);
    for (const phrase of deduped) {
      lines.push(`${category}|${phrase}`);
    }
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function buildPairsChatFile(pairBanter: readonly PairBanter[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const entry of pairBanter) {
    const speakerId = sanitizeIw4xChatLine(entry.speakerId).toLocaleLowerCase();
    const targetId = sanitizeIw4xChatLine(entry.targetId).toLocaleLowerCase();
    if (speakerId.length === 0 || targetId.length === 0) {
      continue;
    }
    const deduped = dedupePhrases(entry.lines);
    for (const phrase of deduped) {
      const dedupeKey = `${speakerId}|${targetId}|${entry.event}|${phrase.toLocaleLowerCase()}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      lines.push(`${speakerId}|${targetId}|${entry.event}|${phrase}`);
    }
  }

  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function emitGscStringArray(
  varExpr: string,
  values: readonly string[],
): string[] {
  const out: string[] = [`\t${varExpr} = [];`];
  for (const [idx, val] of values.entries()) {
    out.push(`\t${varExpr}[${String(idx)}] = "${escapeGscString(val)}";`);
  }
  return out;
}

function emitPersonaRegistrationBlock(entry: SanitizedPersona): string {
  const { id, botName, botNameLower, clanTag, persona } = entry;
  const b = persona.behavior;
  const lines: string[] = [
    `\tp = spawnStruct();`,
    `\tp.id = "${escapeGscString(id)}";`,
    `\tp.botName = "${escapeGscString(botName)}";`,
    `\tp.botNameLower = "${escapeGscString(botNameLower)}";`,
    `\tp.clanTag = "${escapeGscString(clanTag)}";`,
    `\tp.camp = ${String(b.camp)};`,
    `\tp.follow = ${String(b.follow)};`,
    `\tp.sprint = ${String(b.sprint)};`,
    `\tp.jump = ${String(b.jump)};`,
    `\tp.strafe = ${String(b.strafe)};`,
    `\tp.crouch = ${String(b.crouch)};`,
    `\tp.nade = ${String(b.nade)};`,
    `\tp.switchWeapon = ${String(b.switchWeapon)};`,
    `\tp.quickscope = ${b.quickscope ? "true" : "false"};`,
    `\tp.skillBase = ${String(b.skillBase)};`,
  ];

  if (persona.loadout === undefined) {
    lines.push(
      `\tp.hasLoadout = false;`,
      `\tp.primaries = [];`,
      `\tp.secondaries = [];`,
      `\tp.offhands = [];`,
      `\tp.perks = [];`,
    );
  } else {
    lines.push(
      `\tp.hasLoadout = true;`,
      ...emitGscStringArray("p.primaries", persona.loadout.primaries),
      ...emitGscStringArray("p.secondaries", persona.loadout.secondaries),
      ...emitGscStringArray("p.offhands", persona.loadout.offhands),
      ...emitGscStringArray("p.perks", persona.loadout.perks),
    );
  }

  lines.push(
    `\tp.phrases = glitterLoadPersonaPhrases(p.id);`,
    `\tlevel.glitterPersonas[p.botNameLower] = p;`,
    `\tlevel.glitterPersonasById[p.id] = p;`,
    `\tlevel.glitterPersonaIds[level.glitterPersonaIds.size] = p.id;`,
  );

  return lines.join("\n");
}

function buildGscHeader(personas: readonly SanitizedPersona[]): string {
  const personaBlocks = personas
    .map((entry) => emitPersonaRegistrationBlock(entry))
    .join("\n\n");
  const registrationBody = personaBlocks.length > 0 ? `${personaBlocks}\n` : "";

  return `/*
\tglitter_personalities.gsc
\tGenerated by @shepherdjerred/iw4x-glitter-bots for IW4x + Bot Warfare v2.3.0
*/

#include common_scripts\\utility;
#include maps\\mp\\_utility;

init()
{
\tif (getDvar("glitter_chat_rate") == "")
\t{
\t\tsetDvar("glitter_chat_rate", "1.0");
\t}
\tif (getDvar("glitter_custom_loadouts") == "")
\t{
\t\tsetDvar("glitter_custom_loadouts", "1");
\t}
\tif (getDvar("glitter_say") == "")
\t{
\t\tsetDvar("glitter_say", "");
\t}

\tlevel.glitterPersonas = [];
\tlevel.glitterPersonasById = [];
\tlevel.glitterPersonaIds = [];
\tlevel.glitterPairs = [];
\tlevel.glitterFirstBloodDone = false;
\tlevel.glitterLastGlobalChat = 0;
\tlevel.glitterGlobalCooldownMs = 3500;
\tlevel.glitterBotCooldownMs = 6000;

\tglitterRegisterPersonas();
\tglitterLoadPairBanter();

\tlevel thread glitterOnBotConnected();
\tlevel thread glitterWatchPrematch();
\tlevel thread glitterWatchGameEnd();
\tlevel thread glitterWatchNuke();
\tlevel thread glitterWatchRconSay();

\tprintconsole("GlitterBot: initialized " + level.glitterPersonaIds.size + " personas\\n");
}

glitterRegisterPersonas()
{
${registrationBody}}`;
}

function buildGscSource(personas: readonly SanitizedPersona[]): string {
  return (
    [
      buildGscHeader(personas),
      GSC_RUNTIME_CORE,
      GSC_RUNTIME_CHAT,
      GSC_RUNTIME_COMBAT,
      GSC_RUNTIME_MATCH,
    ].join("\n\n") + "\n"
  );
}

export function generateModArtifacts(
  personas: readonly GlitterBotPersona[],
  pairBanter: readonly PairBanter[],
): GeneratedModArtifacts {
  const prepared = preparePersonas(personas);
  const botsTxt = buildBotsTxt(prepared);
  const chatFiles: Record<string, string> = {};

  for (const entry of prepared) {
    chatFiles[`${entry.id}.txt`] = buildPersonaChatFile(entry.persona);
  }
  chatFiles["pairs.txt"] = buildPairsChatFile(pairBanter);

  const gscSource = buildGscSource(prepared);

  return {
    botsTxt,
    chatFiles,
    gscSource,
  };
}
