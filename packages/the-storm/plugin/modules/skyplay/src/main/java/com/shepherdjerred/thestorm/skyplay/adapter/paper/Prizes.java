package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.SkyFish;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.ItemLore;
import java.util.Arrays;
import java.util.List;
import java.util.function.IntFunction;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** Makes the items that {@code skyplay.json} names. */
final class Prizes {

  static final NamespacedKey FISH = new NamespacedKey("thestorm", "sky_fish");

  private static final String VANILLA = "minecraft:";
  private static final String SHARD = "STORM_SHARD";
  private static final String SCROLL = "SPELL_SCROLL";

  /** Where items of other modules come from. */
  record Makers(SkyMaterials materials, StormShards shards, SpellScrolls scrolls) {}

  private final Makers makers;
  private final RandomGenerator random;

  Prizes(Makers makers, RandomGenerator random) {
    this.makers = makers;
    this.random = random;
  }

  /** What makes a stack of {@code item}; a name nobody knows stops the server here. */
  IntFunction<ItemStack> maker(String item) {
    if (item.startsWith(VANILLA)) {
      var material = Material.matchMaterial(item);
      if (material == null || !material.isItem() || material.isAir()) {
        throw new IllegalArgumentException("skyplay.json: no such item: " + item);
      }
      return amount -> ItemStack.of(material, amount);
    }
    if (item.equals(SHARD)) {
      return makers.shards()::create;
    }
    if (item.equals(SCROLL)) {
      return this::scroll;
    }
    if (Arrays.stream(SkyFish.values()).map(SkyFish::name).anyMatch(item::equals)) {
      var fish = SkyFish.valueOf(item);
      return amount -> fish(fish, amount);
    }
    var part = SkyMaterials.Part.valueOf(item);
    return amount -> makers.materials().create(part, amount);
  }

  private ItemStack scroll(int amount) {
    var spells = makers.scrolls().spellIds().stream().sorted().toList();
    var spell = spells.get(random.nextInt(spells.size()));
    return makers.scrolls().scroll(spell, amount).orElseThrow();
  }

  /** Still an ordinary fish to a cook, a cat or a villager. */
  private static ItemStack fish(SkyFish fish, int amount) {
    var item = ItemStack.of(body(fish), amount);
    item.setData(DataComponentTypes.ITEM_NAME, Component.text(name(fish), NamedTextColor.AQUA));
    item.setData(
        DataComponentTypes.LORE,
        ItemLore.lore(
            List.of(
                Component.text(lore(fish), NamedTextColor.GRAY)
                    .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE))));
    item.editPersistentDataContainer(data -> data.set(FISH, PersistentDataType.STRING, fish.id()));
    return item;
  }

  private static Material body(SkyFish fish) {
    return switch (fish) {
      case CLOUD_MINNOW -> Material.COD;
      case GALEFIN -> Material.SALMON;
      case STORMRAY -> Material.TROPICAL_FISH;
      case MOONJELLY -> Material.PUFFERFISH;
    };
  }

  private static String name(SkyFish fish) {
    return switch (fish) {
      case CLOUD_MINNOW -> SkyplayCopy.fishCloudMinnow();
      case GALEFIN -> SkyplayCopy.fishGalefin();
      case STORMRAY -> SkyplayCopy.fishStormray();
      case MOONJELLY -> SkyplayCopy.fishMoonjelly();
    };
  }

  private static String lore(SkyFish fish) {
    return switch (fish) {
      case CLOUD_MINNOW -> SkyplayCopy.fishLoreCloudMinnow();
      case GALEFIN -> SkyplayCopy.fishLoreGalefin();
      case STORMRAY -> SkyplayCopy.fishLoreStormray();
      case MOONJELLY -> SkyplayCopy.fishLoreMoonjelly();
    };
  }
}
