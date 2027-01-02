package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.spells.domain.config.BookConfig;
import java.util.random.RandomGenerator;
import org.bukkit.entity.Monster;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;

/** Hostile mobs that leave a spellbook behind when a player kills them. */
final class BookDrops implements Listener {
  private final SpellItems items;
  private final BookConfig config;
  private final RareFinds finds;
  private final RandomGenerator random;

  BookDrops(SpellItems items, BookConfig config, RareFinds finds, RandomGenerator random) {
    this.items = items;
    this.config = config;
    this.finds = finds;
    this.random = random;
  }

  @EventHandler(ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var fallen = event.getEntity();
    if (!(fallen instanceof Monster)
        || fallen.getKiller() == null
        || random.nextDouble() >= config.dropChance()
        || !finds.left(fallen, random)) {
      return;
    }
    var ids = items.discoverableSpellIds().stream().sorted().toList();
    if (!ids.isEmpty()) {
      event.getDrops().add(items.book(ids.get(random.nextInt(ids.size())), 1).orElseThrow());
    }
  }
}
