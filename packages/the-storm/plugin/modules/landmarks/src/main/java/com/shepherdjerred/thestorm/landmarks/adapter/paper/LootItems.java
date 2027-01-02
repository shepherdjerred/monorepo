package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.domain.loot.Loot;
import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile;
import com.shepherdjerred.thestorm.landmarks.domain.loot.Prize;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.random.RandomGenerator;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.inventory.ItemStack;

/** Turns what a loot table gave into items. */
final class LootItems {

  /** Where the special items come from. */
  record Makers(StormShards shards, SpellScrolls spells, SkyMaterials parts) {}

  private final LootFile file;
  private final Makers makers;
  private final RandomGenerator random;

  LootItems(LootFile file, Makers makers, RandomGenerator random) {
    this.file = file;
    this.makers = makers;
    this.random = random;
    check();
  }

  /** Every prize of every table can be made, so nobody finds an empty vault later. */
  private void check() {
    for (var item : file.worth().keySet()) {
      if (make(new Loot(Prize.of(item), 1)).isEmpty()) {
        throw new IllegalStateException("loot.json names " + item + ", which cannot be made");
      }
    }
  }

  List<ItemStack> roll(String table) {
    var items = new ArrayList<ItemStack>();
    for (var loot : file.roll(table, random)) items.addAll(make(loot));
    return items;
  }

  private List<ItemStack> make(Loot loot) {
    return switch (loot.prize().kind()) {
      case NOTHING -> List.of();
      case SHARD -> List.of(makers.shards().create(loot.amount()));
      case PART -> List.of(part(loot));
      case BOOK -> books(loot.prize().tier(), loot.amount());
      case PLAIN -> plain(loot.prize().key(), loot.amount());
    };
  }

  private ItemStack part(Loot loot) {
    var part = SkyMaterials.Part.valueOf(loot.prize().key().toUpperCase(Locale.ROOT));
    return makers.parts().create(part, loot.amount());
  }

  /** So many books of one tier, each of any spell. */
  List<ItemStack> books(int tier, int amount) {
    var spells =
        makers.spells().discoverableSpellIds().stream()
            .filter(id -> makers.spells().tier(id).orElse(0) == tier)
            .sorted()
            .toList();
    if (spells.isEmpty()) return List.of();
    var books = new ArrayList<ItemStack>();
    for (var k = 0; k < amount; k++) {
      var spell = spells.get(random.nextInt(spells.size()));
      books.add(makers.spells().book(spell, 1).orElseThrow());
    }
    return books;
  }

  private static List<ItemStack> plain(String name, int amount) {
    var key = NamespacedKey.fromString(name);
    var material = key == null ? null : Registry.MATERIAL.get(key);
    if (material == null || material == Material.AIR || !material.isItem()) return List.of();
    var stacks = new ArrayList<ItemStack>();
    for (var left = amount; left > 0; left -= material.getMaxStackSize()) {
      stacks.add(new ItemStack(material, Math.min(left, material.getMaxStackSize())));
    }
    return stacks;
  }
}
