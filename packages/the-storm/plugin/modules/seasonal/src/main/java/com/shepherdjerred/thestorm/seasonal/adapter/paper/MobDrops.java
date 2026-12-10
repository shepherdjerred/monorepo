package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import java.util.List;
import java.util.Optional;
import org.bukkit.entity.EntityType;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.inventory.ItemStack;

/** Event drops from ordinary mob kills; levelled mobs drop them more often when mobs is on. */
final class MobDrops implements Listener {

  private final SeasonalRuntime runtime;
  private final OrdinaryKills kills;
  private final Optional<MobLevels> levels;

  MobDrops(SeasonalRuntime runtime, OrdinaryKills kills, Optional<MobLevels> levels) {
    this.runtime = runtime;
    this.kills = kills;
    this.levels = levels;
  }

  /** Fails at enable when content names an unknown mob or item. */
  static void validate(List<Activity.Drops> drops) {
    for (var activity : drops) {
      for (var drop : activity.table()) {
        RewardGiver.PaperNames.item(drop.material());
        drop.mobs().forEach(EntityType::valueOf);
      }
    }
  }

  @EventHandler(priority = EventPriority.HIGH)
  public void onDeath(EntityDeathEvent event) {
    if (!runtime.live().live()) {
      return;
    }
    var victim = event.getEntity();
    if (kills.killer(victim).isEmpty()) {
      return;
    }
    var type = victim.getType().name();
    var level =
        levels
            .flatMap(mobs -> {
              var found = mobs.levelOf(victim);
              return found.isPresent() ? Optional.of(found.getAsInt()) : Optional.empty();
            })
            .orElse(0);
    for (var active : runtime.active(Activity.Drops.class)) {
      for (var drop : active.activity().table()) {
        if (drop.appliesTo(type) && drop.roll(level, runtime.random())) {
          event
              .getDrops()
              .add(new ItemStack(RewardGiver.PaperNames.item(drop.material()), drop.amount()));
        }
      }
    }
  }
}
