package com.shepherdjerred.thestorm.spells.adapter.paper;

import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerItemConsumeEvent;

/** Reading a spellbook, which teaches its spell for good. */
final class DiscoveryListener implements Listener {
  private final SpellItems items;
  private final Say say;
  private final DuelMagic duels;

  DiscoveryListener(SpellItems items, Say say, DuelMagic duels) {
    this.items = items;
    this.say = say;
    this.duels = duels;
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
    if (duels.participating(player.getUniqueId()) || DuelMagic.copied(event.getItem())) return;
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
