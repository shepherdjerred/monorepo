import type { GlitterBotPersona, SituationCategory } from "#src/schema.ts";

function splitBank(packed: string, delimiter: string): string[] {
  return packed
    .split(delimiter)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function buildPhraseBank(
  packed: Record<SituationCategory, string>,
  delimiter = " ;; ",
): GlitterBotPersona["phrases"] {
  return {
    kill_generic: splitBank(packed.kill_generic, delimiter),
    kill_headshot: splitBank(packed.kill_headshot, delimiter),
    kill_melee: splitBank(packed.kill_melee, delimiter),
    kill_explosive: splitBank(packed.kill_explosive, delimiter),
    kill_sniper: splitBank(packed.kill_sniper, delimiter),
    kill_shotgun: splitBank(packed.kill_shotgun, delimiter),
    death_generic: splitBank(packed.death_generic, delimiter),
    death_melee: splitBank(packed.death_melee, delimiter),
    death_explosive: splitBank(packed.death_explosive, delimiter),
    death_sniper: splitBank(packed.death_sniper, delimiter),
    suicide_fall: splitBank(packed.suicide_fall, delimiter),
    first_blood: splitBank(packed.first_blood, delimiter),
    revenge: splitBank(packed.revenge, delimiter),
    shutdown: splitBank(packed.shutdown, delimiter),
    multikill: splitBank(packed.multikill, delimiter),
    streak_low: splitBank(packed.streak_low, delimiter),
    streak_high: splitBank(packed.streak_high, delimiter),
    streak_godlike: splitBank(packed.streak_godlike, delimiter),
    tilt: splitBank(packed.tilt, delimiter),
    game_start: splitBank(packed.game_start, delimiter),
    game_start_winter: splitBank(packed.game_start_winter, delimiter),
    killstreak_called: splitBank(packed.killstreak_called, delimiter),
    nuke_incoming: splitBank(packed.nuke_incoming, delimiter),
    game_end_win: splitBank(packed.game_end_win, delimiter),
    game_end_loss: splitBank(packed.game_end_loss, delimiter),
    game_end_close: splitBank(packed.game_end_close, delimiter),
    ambient: splitBank(packed.ambient, delimiter),
    reply_buddy: splitBank(packed.reply_buddy, delimiter),
  };
}
