package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellHits;
import java.util.Objects;
import org.bukkit.Server;

/** Counts the casts that landed a blow, by spell, without recording who cast them. */
final class SpellHitCounts {

  private SpellHitCounts() {}

  static void count(SpellHits hits, GameCounters counters, Server server) {
    counters.declare(GameCounter.SPELL_HITS, SpellCasts.spellIds());
    hits.subscribe((caster, spell) -> {
      var player = Objects.requireNonNull(server.getPlayer(caster));
      if (GameCounters.countable(player)) {
        counters.add(GameCounter.SPELL_HITS, spell, player.getWorld());
      }
    });
  }
}
