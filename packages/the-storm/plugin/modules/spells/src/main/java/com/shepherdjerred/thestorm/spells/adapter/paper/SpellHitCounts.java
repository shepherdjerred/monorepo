package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;

/** Counts the casts that landed a blow, by spell, without recording who cast them. */
final class SpellHitCounts {

  private SpellHitCounts() {}

  static void count(SpellHits hits, GameCounters counters) {
    counters.declare(GameCounter.SPELL_HITS, SpellCasts.spellIds());
    hits.subscribe((player, spell) -> {
      if (GameCounters.countable(player)) {
        counters.add(GameCounter.SPELL_HITS, spell, player.getWorld());
      }
    });
  }
}
