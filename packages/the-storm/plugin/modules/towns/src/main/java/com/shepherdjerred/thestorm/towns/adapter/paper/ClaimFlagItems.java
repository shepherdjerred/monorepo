package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.util.ArrayList;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/** Each claim switch reads as its current permissions and the action a click would perform. */
final class ClaimFlagItems {

  private record Text(String name, String detail) {}

  private ClaimFlagItems() {}

  static ItemStack of(ClaimFlag flag, boolean on, boolean editable) {
    var text = text(flag);
    var lore = new ArrayList<Component>();
    lore.add(Component.text(text.detail(), NamedTextColor.GRAY));
    if (editable) {
      lore.add(
          Component.text(
              on ? TownsCopy.settingsFlagDisable() : TownsCopy.settingsFlagEnable(),
              NamedTextColor.YELLOW));
    }
    return MenuButton.icon(
        on ? Material.LIME_DYE : Material.GRAY_DYE,
        Component.text(
            TownsCopy.settingsFlagStatus(
                text.name(), on ? TownsCopy.settingsFlagOn() : TownsCopy.settingsFlagOff()),
            on ? NamedTextColor.GREEN : NamedTextColor.RED),
        lore);
  }

  private static Text text(ClaimFlag flag) {
    return switch (flag) {
      case PVP -> new Text(TownsCopy.settingsFlagPvp(), TownsCopy.settingsFlagPvpDetail());
      case EXPLOSIONS ->
          new Text(TownsCopy.settingsFlagExplosions(), TownsCopy.settingsFlagExplosionsDetail());
      case FIRE_SPREAD ->
          new Text(TownsCopy.settingsFlagFire(), TownsCopy.settingsFlagFireDetail());
      case MOB_GRIEFING ->
          new Text(TownsCopy.settingsFlagMobs(), TownsCopy.settingsFlagMobsDetail());
      case PUBLIC_BUILD ->
          new Text(TownsCopy.settingsFlagBuild(), TownsCopy.settingsFlagBuildDetail());
      case PUBLIC_SWITCHES ->
          new Text(TownsCopy.settingsFlagSwitches(), TownsCopy.settingsFlagSwitchesDetail());
      case PUBLIC_ARRIVALS ->
          new Text(TownsCopy.settingsFlagArrivals(), TownsCopy.settingsFlagArrivalsDetail());
      case PUBLIC_ENTITIES ->
          new Text(TownsCopy.settingsFlagEntities(), TownsCopy.settingsFlagEntitiesDetail());
      case FRIENDS ->
          new Text(TownsCopy.settingsFlagFriends(), TownsCopy.settingsFlagFriendsDetail());
      case PRIVATE_PICKUP ->
          new Text(TownsCopy.settingsFlagPickup(), TownsCopy.settingsFlagPickupDetail());
    };
  }
}
