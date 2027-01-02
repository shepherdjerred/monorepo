package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import java.util.ArrayList;
import java.util.List;
import net.citizensnpcs.api.npc.NPC;
import org.bukkit.Material;
import org.bukkit.entity.EntityType;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** The boats and horses that Citizens NPCs ride. */
final class CitizensMounts {

  private CitizensMounts() {}

  /**
   * The mounts to destroy with {@code rider}. While another body of the same story NPC stays, only
   * the mount this one sits on goes, because the other one may be riding a mount too.
   */
  static List<NPC> leavingWith(NPC rider, Iterable<NPC> registry) {
    String id = rider.data().get(CitizensBodies.OWNER);
    var mounts = new ArrayList<NPC>();
    var anotherStays = false;
    for (var npc : registry) {
      if (id.equals(npc.data().get(CitizensBodies.MOUNT_OWNER))) mounts.add(npc);
      anotherStays |= !npc.equals(rider) && id.equals(npc.data().get(CitizensBodies.OWNER));
    }
    if (anotherStays) {
      var body = rider.getEntity();
      var vehicle = body == null ? null : body.getVehicle();
      mounts.removeIf(mount -> vehicle == null || !CitizensBodies.isCurrentVehicle(mount, vehicle));
    }
    return List.copyOf(mounts);
  }

  static @Nullable ItemStack horseArmor(Mount.Horse.Armor armor) {
    return switch (armor) {
      case NONE -> null;
      case LEATHER -> new ItemStack(Material.LEATHER_HORSE_ARMOR);
      case IRON -> new ItemStack(Material.IRON_HORSE_ARMOR);
      case GOLD -> new ItemStack(Material.GOLDEN_HORSE_ARMOR);
      case DIAMOND -> new ItemStack(Material.DIAMOND_HORSE_ARMOR);
    };
  }

  static EntityType boatType(Mount.Boat.Wood wood) {
    return switch (wood) {
      case OAK -> EntityType.OAK_BOAT;
      case SPRUCE -> EntityType.SPRUCE_BOAT;
      case BIRCH -> EntityType.BIRCH_BOAT;
      case JUNGLE -> EntityType.JUNGLE_BOAT;
      case ACACIA -> EntityType.ACACIA_BOAT;
      case DARK_OAK -> EntityType.DARK_OAK_BOAT;
      case MANGROVE -> EntityType.MANGROVE_BOAT;
      case CHERRY -> EntityType.CHERRY_BOAT;
      case PALE_OAK -> EntityType.PALE_OAK_BOAT;
      case BAMBOO -> EntityType.BAMBOO_RAFT;
    };
  }
}
