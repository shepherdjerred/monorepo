package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tnt;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Color;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Entity;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/** The marks that tell a war's own items and shots from ordinary ones, and its sides apart. */
final class Tags {

  private static final Color RED = Color.fromRGB(0xD03030);
  private static final Color BLUE = Color.fromRGB(0x3060D8);

  private final NamespacedKey arm;
  private final NamespacedKey side;
  private final NamespacedKey bomb;
  private final Plugin plugin;
  private final Tnt tnt;

  /**
   * @param tnt what explosives cost, for their names
   */
  Tags(Plugin plugin, Tnt tnt) {
    this.plugin = plugin;
    this.tnt = tnt;
    arm = new NamespacedKey(plugin, "war_arm");
    side = new NamespacedKey(plugin, "war_side");
    bomb = new NamespacedKey(plugin, "war_bomb");
  }

  static Color color(Side side) {
    return side == Side.ATTACKERS ? RED : BLUE;
  }

  static Component named(String text, Side side) {
    return Component.text(text, side == Side.ATTACKERS ? NamedTextColor.RED : NamedTextColor.BLUE);
  }

  /** A Bomb Bow shooting arrows of {@code level}, from 0. */
  ItemStack bow(int level, WarConfig.Potency potency) {
    var bow =
        item(
            Arm.BOMB_BOW,
            WarCopy.armBombBow(
                String.valueOf(potency.times()), String.valueOf(tnt.cost(potency.times()))));
    bow.editMeta(meta -> {
      meta.getPersistentDataContainer().set(bomb, PersistentDataType.INTEGER, level);
      rest(meta, Arm.BOMB_BOW);
      meta.setUnbreakable(true);
    });
    return bow;
  }

  /** A satchel, which is thrown again and again: what it takes is TNT. */
  ItemStack satchel() {
    var satchel = item(Arm.SATCHEL, WarCopy.armSatchel(String.valueOf(tnt.cost(1))));
    satchel.editMeta(meta -> rest(meta, Arm.SATCHEL));
    return satchel;
  }

  /** Has {@code kind} cool down by itself, so plain bows and TNT stay ready meanwhile. */
  private void rest(ItemMeta meta, Arm kind) {
    var cooldown = meta.getUseCooldown();
    cooldown.setCooldownSeconds(1);
    cooldown.setCooldownGroup(
        new NamespacedKey(plugin, "war_" + kind.name().toLowerCase(Locale.ROOT)));
    meta.setUseCooldown(cooldown);
  }

  /** The potency a Bomb Bow is set to. */
  int level(ItemStack bow) {
    return bow.getPersistentDataContainer().getOrDefault(bomb, PersistentDataType.INTEGER, 0);
  }

  ItemStack item(Arm kind) {
    return item(kind, kind.title());
  }

  private ItemStack item(Arm kind, String title) {
    var item = new ItemStack(kind.material(), kind.amount());
    item.editMeta(meta -> {
      meta.displayName(
          Component.text(title, NamedTextColor.GOLD).decoration(TextDecoration.ITALIC, false));
      meta.setEnchantmentGlintOverride(true);
      meta.getPersistentDataContainer().set(arm, PersistentDataType.STRING, kind.name());
    });
    return item;
  }

  Optional<Arm> arm(@Nullable ItemStack item) {
    if (item == null || item.isEmpty()) return Optional.empty();
    var name = item.getPersistentDataContainer().get(arm, PersistentDataType.STRING);
    return Optional.ofNullable(name).flatMap(Arm::named);
  }

  void side(Entity shot, Side whose) {
    shot.getPersistentDataContainer().set(side, PersistentDataType.STRING, whose.key());
  }

  /** The side a marked shot was fired for. */
  Optional<Side> side(Entity shot) {
    var key = shot.getPersistentDataContainer().get(side, PersistentDataType.STRING);
    return Arrays.stream(Side.values()).filter(whose -> whose.key().equals(key)).findFirst();
  }

  void bomb(Entity arrow, int level) {
    arrow.getPersistentDataContainer().set(bomb, PersistentDataType.INTEGER, level);
    arrow.setGlowing(true);
  }

  /** The potency of a bomb arrow; nothing for any other. */
  Optional<Integer> bomb(Entity arrow) {
    return Optional.ofNullable(
        arrow.getPersistentDataContainer().get(bomb, PersistentDataType.INTEGER));
  }
}
