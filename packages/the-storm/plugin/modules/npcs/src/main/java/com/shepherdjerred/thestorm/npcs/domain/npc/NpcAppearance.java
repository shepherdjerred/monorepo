package com.shepherdjerred.thestorm.npcs.domain.npc;

import java.util.Map;
import java.util.Optional;

/** Cosmetic equipment and an optional ambient companion. */
public record NpcAppearance(Map<Slot, Item> equipment, Optional<Pet> pet) {

  public static final NpcAppearance EMPTY = new NpcAppearance(Map.of(), Optional.empty());

  public NpcAppearance {
    equipment = Map.copyOf(equipment);
    equipment.forEach((slot, item) -> {
      if (slot != item.slot && !(slot == Slot.OFF_HAND && item.slot == Slot.HAND)) {
        throw new IllegalArgumentException(item + " cannot be worn in " + slot);
      }
    });
  }

  public enum Pet {
    CAT,
    DOG
  }

  public enum Slot {
    HAND,
    OFF_HAND,
    HEAD,
    CHEST,
    LEGS,
    FEET
  }

  /** Supported visual items, with their Minecraft item names and compatible slots. */
  public enum Item {
    IRON_SWORD(Slot.HAND),
    IRON_HOE(Slot.HAND),
    IRON_AXE(Slot.HAND),
    IRON_PICKAXE(Slot.HAND),
    FISHING_ROD(Slot.HAND),
    BREAD(Slot.HAND),
    HONEY_BOTTLE(Slot.HAND),
    BOOK(Slot.HAND),
    SPYGLASS(Slot.HAND),
    LANTERN(Slot.HAND),
    LEATHER_HELMET(Slot.HEAD),
    CHAINMAIL_CHESTPLATE(Slot.CHEST),
    CHAINMAIL_LEGGINGS(Slot.LEGS),
    IRON_CHESTPLATE(Slot.CHEST),
    LEATHER_BOOTS(Slot.FEET),
    CHAINMAIL_BOOTS(Slot.FEET),
    IRON_BOOTS(Slot.FEET);

    private final Slot slot;

    Item(Slot slot) {
      this.slot = slot;
    }
  }
}
