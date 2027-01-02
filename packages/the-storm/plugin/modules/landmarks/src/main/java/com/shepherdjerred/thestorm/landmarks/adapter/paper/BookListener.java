package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMobs;
import com.shepherdjerred.thestorm.landmarks.domain.BookDrops;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import java.util.random.RandomGenerator;
import org.bukkit.World;
import org.bukkit.entity.Enemy;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;

/**
 * Spell books from the monsters of Skylands. Only mobs with a level count, which leaves out
 * spawners, eggs and the mobs of events.
 */
record BookListener(World world, BookDrops drops, LootItems items, Source source)
    implements Listener {

  record Source(MobLevels levels, RandomGenerator random) {}

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var mob = event.getEntity();
    if (!(mob instanceof Enemy) || mob.getKiller() == null || !mob.getWorld().equals(world)) return;
    if (mob.getPersistentDataContainer().has(EventMobs.KEY)) return;
    var level = source.levels().levelOf(mob);
    if (level.isEmpty()) return;
    var tier = drops.roll(level.getAsInt(), source.random());
    if (tier.isPresent()) event.getDrops().addAll(items.books(tier.getAsInt(), 1));
  }
}
