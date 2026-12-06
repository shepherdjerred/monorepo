import { GROUP_A_PERSONAS } from "./phrase-banks/group-a.ts";
import { GROUP_B_PERSONAS } from "./phrase-banks/group-b.ts";
import { GROUP_C_PERSONAS } from "./phrase-banks/group-c.ts";
import { PAIR_BANTER as RAW_PAIR_BANTER } from "./phrase-banks/pairs.ts";
import type { GlitterBotPersona, PairBanter } from "./schema.ts";

export const ALL_PERSONAS: readonly GlitterBotPersona[] = [
  ...GROUP_A_PERSONAS,
  ...GROUP_B_PERSONAS,
  ...GROUP_C_PERSONAS,
];

export const PAIR_BANTER: readonly PairBanter[] = [...RAW_PAIR_BANTER];

export function findPersonaById(id: string): GlitterBotPersona | undefined {
  const normalized = id.trim().toLocaleLowerCase();
  return ALL_PERSONAS.find((persona) => persona.id === normalized);
}

export function findPersonaByAlias(
  query: string,
): GlitterBotPersona | undefined {
  const normalized = query.trim().toLocaleLowerCase();
  return ALL_PERSONAS.find(
    (persona) =>
      persona.id === normalized ||
      persona.botName.toLocaleLowerCase() === normalized ||
      persona.aliases.some((alias) => alias.toLocaleLowerCase() === normalized),
  );
}
