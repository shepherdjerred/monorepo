package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import java.util.List;
import java.util.random.RandomGenerator;
import org.bukkit.entity.Monster;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;

/** Spellbook discoveries from hostile mobs and permanent learning. */
final class DiscoveryListener implements Listener {
  private final SpellItems items;
  private final Say say;
  private final RandomGenerator random;
  private final DuelMagic duels;

  DiscoveryListener(SpellItems items, Say say, RandomGenerator random) {
    this(items, say, random, new DuelMagic(new Services()));
  }

  DiscoveryListener(SpellItems items, Say say, RandomGenerator random, DuelMagic duels) {
    this.items = items;
    this.say = say;
    this.random = random;
    this.duels = duels;
  }

  @EventHandler(ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var killer = event.getEntity().getKiller();
    if (!(event.getEntity() instanceof Monster)
        || killer == null
        || !duels.discovery(killer)
        || !killer.getWorld().equals(event.getEntity().getWorld())
        || random.nextInt(200) != 0) {
      return;
    }
    List<String> ids = items.discoverableSpellIds().stream().sorted().toList();
    if (!ids.isEmpty()) {
      event.getDrops().add(items.book(ids.get(random.nextInt(ids.size())), 1).orElseThrow());
    }
  }

  // Honor earlier consume vetoes, then take over consumption. Paper saves the inventory and
  // learned-spell data together. Both mutations must complete in this tick, before a logout or
  // save.
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onRead(PlayerItemConsumeEvent event) {
    if (!(items.identify(event.getItem()).orElse(null) instanceof SpellIdentity.Book book)) {
      return;
    }
    event.setCancelled(true);
    var player = event.getPlayer();
    if (!duels.discovery(player) || DuelMagic.copied(event.getItem())) return;
    if (!items.discoverableSpellIds().contains(book.spell().id())
        || Access.learned(player, book.spell())) {
      say.info(player, "You already know this spell or cannot learn it right now.");
      return;
    }
    var inventory = player.getInventory();
    var held = inventory.getItem(event.getHand());
    if (held.isEmpty() || !held.isSimilar(event.getItem())) {
      return;
    }
    inventory.setItem(
        event.getHand(), held.getAmount() == 1 ? null : held.asQuantity(held.getAmount() - 1));
    Access.learn(player, book.spell());
    say.success(player, "You learned " + book.spell().id() + ".");
  }
}
