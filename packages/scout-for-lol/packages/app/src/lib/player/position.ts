const POSITION_LABELS: Record<string, string> = {
  TOP: "Top",
  JUNGLE: "Jungle",
  MIDDLE: "Mid",
  MID: "Mid",
  BOTTOM: "Bot",
  BOT: "Bot",
  ADC: "Bot",
  UTILITY: "Support",
  SUPPORT: "Support",
};

/** "Mid", for a position however Riot or Scout spells it. */
export function formatPosition(position: string): string {
  return POSITION_LABELS[position.trim().toUpperCase()] ?? position;
}
