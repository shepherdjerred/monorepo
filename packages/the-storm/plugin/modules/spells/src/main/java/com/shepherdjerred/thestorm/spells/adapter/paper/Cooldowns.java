package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.UseCooldown;
import java.time.Instant;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Ending a cooldown early (Stormlord readies Storm Call): the timer and the item overlay. */
public final class Cooldowns {

  private Cooldowns() {}

  /**
   * Ends {@code player}'s cooldown in {@code group} now: the spell is ready again and the overlay
   * on every item of the group clears.
   */
  public static void reset(SpellState state, Player player, String group, Instant now) {
    state.cooldowns().stop(new CooldownKey(player.getUniqueId(), group), now);
    player.setCooldown(groupItem(group), 0);
  }

  /** An item in cooldown {@code group}: setting its cooldown sets the whole group's. */
  private static ItemStack groupItem(String group) {
    var item = ItemStack.of(Material.PAPER);
    item.setData(
        DataComponentTypes.USE_COOLDOWN,
        UseCooldown.useCooldown(1).cooldownGroup(SpellItems.cooldownGroup(group)).build());
    return item;
  }
}
