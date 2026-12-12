package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.app.FocusReceipts;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.domain.FocusKey;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.inventory.Inventory;

/** Recovers receipts from foci that still exist and match their owner's current generation. */
final class FocusReceiptRecovery implements Listener {
  private final SpellItems items;
  private final SpellState state;
  private final FocusReceipts receipts;
  private final SpellCasts casts;
  private final Async async;

  FocusReceiptRecovery(
      SpellItems items, SpellState state, Binder.FocusSupport support, Async async) {
    this.items = items;
    this.state = state;
    this.receipts = support.receipts();
    this.casts = support.casts();
    this.async = async;
  }

  @EventHandler
  public void join(PlayerJoinEvent event) {
    recover(event.getPlayer());
  }

  void recover(Player player) {
    if (!state.ready()) return;
    recover(player, player.getInventory());
    recover(player, player.getEnderChest());
  }

  private void recover(Player player, Inventory inventory) {
    for (var item : java.util.Objects.requireNonNull(inventory.getContents())) {
      if (item == null || item.isEmpty()) continue;
      if (items.identify(item).orElse(null) instanceof SpellIdentity.Focus focus
          && focus.owner().equals(player.getUniqueId())
          && state
              .foci()
              .isCurrent(new FocusKey(focus.owner(), focus.spell()), focus.generation())) {
        var key = new FocusKey(focus.owner(), focus.spell());
        async.onMain(
            receipts.record(key),
            "recovering focus receipt",
            ignored -> casts.focusBound(key.player()),
            failure ->
                async.logger().error("Could not recover focus receipt for {}", key, failure));
      }
    }
  }
}
